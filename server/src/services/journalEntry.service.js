import mongoose from "mongoose";
import { JournalEntry } from "../models/journalEntry.model.js";
import { CoaAccount } from "../models/coaAccount.model.js";
import { Expense } from "../models/expense.model.js";
import { SavingsWithdrawal } from "../models/savingsWithdrawal.model.js";
import { BankReconciliation } from "../models/bankReconciliation.model.js";
import { BankReconciliationItem } from "../models/bankReconciliationItem.model.js";
import { recalculateReconciliationBalance } from "./bankReconciliationBalance.service.js";

export class JournalEntryError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "JournalEntryError";
    this.statusCode = statusCode;
  }
}

function idOf(value) {
  if (value === undefined || value === null) return "";
  return String(value._id || value);
}

function toCents(value, fieldLabel) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new JournalEntryError(`${fieldLabel} harus berupa angka nol atau lebih.`);
  }
  return Math.round((amount + Number.EPSILON) * 100);
}

function toAmount(cents) {
  return cents / 100;
}

function normalizeDate(value) {
  const date = value instanceof Date ? new Date(value) : new Date(String(value || ""));
  if (Number.isNaN(date.getTime())) throw new JournalEntryError("Tanggal jurnal tidak valid.");
  return date;
}

async function prepareEntry(input, existingLines = []) {
  const description = String(input?.description || "").trim();
  if (!description) throw new JournalEntryError("Deskripsi jurnal wajib diisi.");
  if (description.length > 500) throw new JournalEntryError("Deskripsi jurnal maksimal 500 karakter.");
  if (!Array.isArray(input?.lines) || input.lines.length < 2) {
    throw new JournalEntryError("Jurnal harus memiliki minimal dua baris.");
  }

  const existingLineIds = new Set(existingLines.map((line) => idOf(line._id)));
  const usedLineIds = new Set();
  let debitCents = 0;
  let creditCents = 0;
  const normalizedLines = input.lines.map((line, index) => {
    const accountId = String(line?.accountId || "");
    if (!mongoose.Types.ObjectId.isValid(accountId)) {
      throw new JournalEntryError(`Pilih akun yang valid pada baris ${index + 1}.`);
    }

    const debit = toCents(line?.debit, `Debit baris ${index + 1}`);
    const credit = toCents(line?.credit, `Kredit baris ${index + 1}`);
    if ((debit > 0) === (credit > 0)) {
      throw new JournalEntryError(`Isi tepat satu sisi Debit atau Kredit pada baris ${index + 1}.`);
    }

    let lineId;
    if (line?._id) {
      lineId = String(line._id);
      if (!mongoose.Types.ObjectId.isValid(lineId) || !existingLineIds.has(lineId) || usedLineIds.has(lineId)) {
        throw new JournalEntryError(`Referensi baris ${index + 1} tidak valid.`);
      }
      usedLineIds.add(lineId);
    }

    debitCents += debit;
    creditCents += credit;
    return {
      ...(lineId ? { _id: lineId } : {}),
      accountId,
      description: String(line?.description || "").trim().slice(0, 255),
      debit: toAmount(debit),
      credit: toAmount(credit),
    };
  });

  if (debitCents !== creditCents) throw new JournalEntryError("Total Debit dan Kredit harus seimbang.");

  const accountIds = [...new Set(normalizedLines.map((line) => line.accountId))];
  const accounts = await CoaAccount.find({ _id: { $in: accountIds }, isActive: true })
    .select("_id")
    .lean();
  const activeIds = new Set(accounts.map((account) => idOf(account._id)));
  const missingAccount = accountIds.find((accountId) => !activeIds.has(accountId));
  if (missingAccount) throw new JournalEntryError("Akun tidak ditemukan atau sudah nonaktif.");

  const transactionDate = normalizeDate(input.transactionDate);
  const notes = String(input.notes || "").trim();
  return { transactionDate, description, notes, lines: normalizedLines };
}

function lineSignature(line) {
  return [idOf(line.accountId), Number(line.debit || 0), Number(line.credit || 0), String(line.description || "")].join("|");
}

function findEntryLine(entry, lineId) {
  return entry?.lines?.find((line) => idOf(line._id) === idOf(lineId));
}

async function assertCompletedReconciliationLocks(entry, nextData = null) {
  const completedItems = await BankReconciliationItem.find({ journalEntryId: entry._id })
    .populate("reconciliationId", "status")
    .lean();
  const lockedItems = completedItems.filter((item) => item.reconciliationId?.status === "completed");
  if (!lockedItems.length) return;
  if (!nextData) throw new JournalEntryError("Jurnal ini sudah dipakai di rekonsiliasi selesai dan tidak bisa dihapus.", 409);

  if (String(nextData.description || "") !== String(entry.description || "")
    || String(nextData.notes || "") !== String(entry.notes || "")) {
    throw new JournalEntryError("Deskripsi dan catatan jurnal yang sudah direkonsiliasi tidak bisa diubah.", 409);
  }

  if (normalizeDate(nextData.transactionDate).getTime() !== new Date(entry.transactionDate).getTime()) {
    throw new JournalEntryError("Tanggal jurnal yang sudah direkonsiliasi tidak bisa diubah.", 409);
  }

  for (const item of lockedItems) {
    const previousLine = findEntryLine(entry, item.journalLineId);
    const nextLine = nextData.lines.find((line) => idOf(line._id) === idOf(item.journalLineId));
    if (!previousLine || !nextLine || lineSignature(previousLine) !== lineSignature(nextLine)) {
      throw new JournalEntryError("Baris yang sudah direkonsiliasi selesai tidak bisa diubah.", 409);
    }
  }
}

async function synchronizeInProgressReconciliations(entry) {
  const items = await BankReconciliationItem.find({ journalEntryId: entry._id });
  const reconciliationIds = [...new Set(items.map((item) => idOf(item.reconciliationId)))];
  const accountIds = [...new Set(entry.lines.map((line) => idOf(line.accountId)))];
  const reconciliations = await BankReconciliation.find({
    $or: [
      ...(reconciliationIds.length ? [{ _id: { $in: reconciliationIds } }] : []),
      { accountId: { $in: accountIds }, statementEndDate: { $gte: entry.transactionDate } },
    ],
    status: "in_progress",
  });
  const activeById = new Map(reconciliations.map((recon) => [idOf(recon._id), recon]));
  const itemByKey = new Map(items.map((item) => [`${idOf(item.reconciliationId)}:${idOf(item.journalLineId)}`, item]));

  for (const recon of reconciliations) {
    const reconId = idOf(recon._id);
    const eligibleLines = entry.lines.filter((line) =>
      idOf(line.accountId) === idOf(recon.accountId)
      && new Date(entry.transactionDate) <= new Date(recon.statementEndDate));
    const eligibleById = new Map(eligibleLines.map((line) => [idOf(line._id), line]));

    for (const item of items.filter((candidate) => idOf(candidate.reconciliationId) === reconId)) {
      const line = eligibleById.get(idOf(item.journalLineId));
      if (!line) {
        await BankReconciliationItem.deleteOne({ _id: item._id });
        continue;
      }
      const oldLine = findEntryLine({ lines: entry.$locals.previousLines || [] }, item.journalLineId);
      const transactionDateChanged = entry.$locals.previousTransactionDate
        && new Date(entry.$locals.previousTransactionDate).getTime() !== new Date(entry.transactionDate).getTime();
      if (item.isMatched && (transactionDateChanged || (oldLine && lineSignature(oldLine) !== lineSignature(line)))) {
        item.isMatched = false;
        item.matchedAt = null;
        await item.save();
      }
    }

    for (const line of eligibleLines) {
      const key = `${reconId}:${idOf(line._id)}`;
      if (!itemByKey.has(key) || !await BankReconciliationItem.exists({
        reconciliationId: recon._id,
        journalEntryId: entry._id,
        journalLineId: line._id,
      })) {
        await BankReconciliationItem.create({
          reconciliationId: recon._id,
          journalEntryId: entry._id,
          journalLineId: line._id,
          isMatched: false,
        });
      }
    }
    await recalculateReconciliationBalance(recon._id);
  }

  for (const item of items) {
    const recon = activeById.get(idOf(item.reconciliationId));
    if (!recon) continue;
    const lineStillEligible = entry.lines.some((line) =>
      idOf(line._id) === idOf(item.journalLineId)
      && idOf(line.accountId) === idOf(recon.accountId)
      && new Date(entry.transactionDate) <= new Date(recon.statementEndDate));
    if (!lineStillEligible) await BankReconciliationItem.deleteOne({ _id: item._id });
  }
}

export async function createJournalEntry(input) {
  const data = await prepareEntry(input);
  const entry = await JournalEntry.create(data);
  await synchronizeInProgressReconciliations(entry);
  return entry;
}

export async function createSavingsWithdrawalJournalEntry({ withdrawalId, input }) {
  const linkedWithdrawalId = String(withdrawalId || "");
  if (!mongoose.Types.ObjectId.isValid(linkedWithdrawalId)) {
    throw new JournalEntryError("Referensi penutupan tabungan tidak valid.");
  }
  if (await JournalEntry.exists({ savingsWithdrawalId: linkedWithdrawalId })) {
    throw new JournalEntryError("Jurnal penutupan tabungan sudah pernah dibuat.", 409);
  }

  const data = await prepareEntry(input);
  const entry = await JournalEntry.create({ ...data, savingsWithdrawalId: linkedWithdrawalId });
  try {
    await synchronizeInProgressReconciliations(entry);
    return entry;
  } catch (error) {
    await deleteSavingsWithdrawalJournalEntry(linkedWithdrawalId).catch(() => {});
    throw error;
  }
}

export async function getJournalEntry(id) {
  if (!mongoose.Types.ObjectId.isValid(String(id || ""))) return null;
  const entry = await JournalEntry.findById(id)
    .populate("lines.accountId", "accountName accountCode currency submenuId")
    .lean();
  if (!entry) return null;

  const withdrawalId = idOf(entry.savingsWithdrawalId);
  if (!withdrawalId) return entry;
  const withdrawal = await SavingsWithdrawal.findById(withdrawalId)
    .select("source status expenseId")
    .populate({ path: "expenseId", select: "accountId" })
    .lean();
  entry.savingsWithdrawalId = withdrawal || { _id: withdrawalId, source: "missing" };
  return entry;
}

async function assertPaidSavingsWithdrawalEditIsSafe(entry, nextData) {
  const withdrawal = await SavingsWithdrawal.findById(entry.savingsWithdrawalId).lean();
  if (!withdrawal
    || withdrawal.source !== "admin_legacy"
    || withdrawal.status !== "paid"
    || idOf(withdrawal.journalEntryId) !== idOf(entry._id)
    || !withdrawal.expenseId) {
    throw new JournalEntryError("Jurnal penutupan ini tidak memiliki data pembayaran lengkap dan tidak dapat diedit di sini.", 409);
  }

  const expense = await Expense.findById(withdrawal.expenseId).lean();
  if (!expense
    || expense.status !== "paid"
    || idOf(expense.savingsWithdrawalId) !== idOf(withdrawal._id)
    || !expense.accountId) {
    throw new JournalEntryError("Bukti pembayaran penutupan tabungan tidak cocok. Jurnal tidak dapat diedit.", 409);
  }

  if (new Date(nextData.transactionDate).getTime() !== new Date(entry.transactionDate).getTime()) {
    throw new JournalEntryError("Tanggal jurnal penutupan mengikuti tanggal transfer dan tidak dapat diubah.", 409);
  }

  const previousLinesById = new Map(entry.lines.map((line) => [idOf(line._id), line]));
  if (nextData.lines.length !== previousLinesById.size) {
    throw new JournalEntryError("Jumlah baris jurnal penutupan yang sudah dibayar tidak dapat diubah.", 409);
  }

  for (const line of nextData.lines) {
    const previousLine = previousLinesById.get(idOf(line._id));
    if (!previousLine
      || toCents(line.debit, "Debit") !== toCents(previousLine.debit, "Debit")
      || toCents(line.credit, "Kredit") !== toCents(previousLine.credit, "Kredit")) {
      throw new JournalEntryError("Nominal jurnal penutupan yang sudah dibayar tidak dapat diubah.", 409);
    }
  }

  const bankAccountId = idOf(expense.accountId);
  const previousBankLines = entry.lines.filter((line) => idOf(line.accountId) === bankAccountId);
  const nextBankLines = nextData.lines.filter((line) => idOf(line.accountId) === bankAccountId);
  if (previousBankLines.length !== 1
    || nextBankLines.length !== 1
    || idOf(previousBankLines[0]._id) !== idOf(nextBankLines[0]._id)
    || Number(previousBankLines[0].debit) !== 0
    || Number(nextBankLines[0].debit) !== 0) {
    throw new JournalEntryError("Akun bank dan baris transfer harus tetap sesuai dengan bukti pembayaran.", 409);
  }

  const debitCents = nextData.lines.reduce((sum, line) => sum + toCents(line.debit, "Debit"), 0);
  const creditCents = nextData.lines.reduce((sum, line) => sum + toCents(line.credit, "Kredit"), 0);
  const nonBankCreditCents = nextData.lines
    .filter((line) => idOf(line.accountId) !== bankAccountId)
    .reduce((sum, line) => sum + toCents(line.credit, "Kredit"), 0);
  const expectedGross = toCents(withdrawal.grossAmount, "Saldo bruto");
  const expectedNonBankCredit = toCents(withdrawal.penaltyAmount, "Penalti")
    + toCents(withdrawal.otherDeductionAmount, "Potongan lainnya");
  const expectedBankCredit = toCents(withdrawal.netAmount, "Jumlah bersih")
    + toCents(withdrawal.bankFeeAmount, "Biaya bank");

  if (debitCents !== expectedGross
    || creditCents !== expectedGross
    || nonBankCreditCents !== expectedNonBankCredit
    || toCents(nextBankLines[0].credit, "Kredit bank") !== expectedBankCredit
    || Math.abs(Number(expense.amount) - Number(withdrawal.netAmount)) > 0.01) {
    throw new JournalEntryError("Nominal jurnal tidak cocok dengan data penutupan dan bukti transfer.", 409);
  }
}

export async function updateJournalEntry(id, input) {
  const entry = await JournalEntry.findById(id);
  if (!entry) return null;
  const previousLines = entry.lines.map((line) => line.toObject());
  const previousTransactionDate = new Date(entry.transactionDate);
  const data = await prepareEntry(input, entry.lines);
  if (entry.savingsWithdrawalId) await assertPaidSavingsWithdrawalEditIsSafe(entry, data);
  entry.$locals.previousLines = previousLines;
  entry.$locals.previousTransactionDate = previousTransactionDate;
  await assertCompletedReconciliationLocks(entry, data);
  entry.transactionDate = data.transactionDate;
  entry.description = data.description;
  entry.notes = data.notes;
  entry.lines = data.lines;
  await entry.save();
  await synchronizeInProgressReconciliations(entry);
  return entry;
}

async function deleteJournalEntryDocument(entry) {
  const activeItems = await BankReconciliationItem.find({ journalEntryId: entry._id });
  const reconciliationIds = [...new Set(activeItems.map((item) => idOf(item.reconciliationId)))];
  await BankReconciliationItem.deleteMany({ journalEntryId: entry._id });
  for (const reconciliationId of reconciliationIds) {
    await recalculateReconciliationBalance(reconciliationId);
  }
  await JournalEntry.deleteOne({ _id: entry._id });
  return entry;
}

export async function deleteJournalEntry(id) {
  const entry = await JournalEntry.findById(id);
  if (!entry) return null;
  if (entry.savingsWithdrawalId) {
    throw new JournalEntryError("Jurnal penutupan tabungan terhubung ke bukti pembayaran dan tidak dapat dihapus dari Transaksi.", 409);
  }
  await assertCompletedReconciliationLocks(entry);
  return deleteJournalEntryDocument(entry);
}

export async function deleteSavingsWithdrawalJournalEntry(withdrawalId) {
  const entry = await JournalEntry.findOne({ savingsWithdrawalId: withdrawalId });
  if (!entry) return null;
  await assertCompletedReconciliationLocks(entry);
  return deleteJournalEntryDocument(entry);
}
