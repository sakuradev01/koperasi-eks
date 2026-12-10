import { calculateSavingsWithdrawalSnapshot } from "../domain/withdrawalPolicy.js";
import { SavingsWithdrawalError } from "./submitWithdrawal.js";

const normalizeMoney = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(Math.max(0, amount)) : 0;
};
const normalizeText = (value) => String(value ?? "").trim();

function moneyToCents(value, label) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new SavingsWithdrawalError(`${label} harus berupa angka nol atau lebih.`, 422, "INVALID_JOURNAL_AMOUNT");
  }
  return Math.round((amount + Number.EPSILON) * 100);
}

function normalizeJournalLines(lines, { grossAmount, penaltyAmount, otherDeductionAmount, bankAccountId }) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new SavingsWithdrawalError("Jurnal penutupan harus memiliki minimal dua baris.", 422, "JOURNAL_LINES_REQUIRED");
  }

  let debitTotal = 0;
  let creditTotal = 0;
  const normalized = lines.map((line, index) => {
    const accountId = normalizeText(line.accountId);
    if (!accountId) {
      throw new SavingsWithdrawalError(`Pilih akun pada baris jurnal ${index + 1}.`, 422, "JOURNAL_ACCOUNT_REQUIRED");
    }
    const debitCents = moneyToCents(line.debit, `Debit baris ${index + 1}`);
    const creditCents = moneyToCents(line.credit, `Kredit baris ${index + 1}`);
    if ((debitCents > 0) === (creditCents > 0)) {
      throw new SavingsWithdrawalError(`Isi tepat satu sisi debit atau kredit pada baris ${index + 1}.`, 422, "JOURNAL_LINE_SIDE_REQUIRED");
    }
    debitTotal += debitCents;
    creditTotal += creditCents;
    return {
      accountId,
      description: normalizeText(line.description),
      debit: debitCents / 100,
      credit: creditCents / 100,
      debitCents,
      creditCents,
    };
  });

  const expectedGross = moneyToCents(grossAmount, "Saldo bruto");
  const expectedPenalty = moneyToCents(penaltyAmount, "Penalti");
  const expectedOtherDeduction = moneyToCents(otherDeductionAmount, "Potongan lainnya");
  const expectedBankCredit = expectedGross - expectedPenalty - expectedOtherDeduction;
  const bankLines = normalized.filter((line) => line.accountId === bankAccountId);
  const nonBankCredit = normalized
    .filter((line) => line.accountId !== bankAccountId)
    .reduce((sum, line) => sum + line.creditCents, 0);
  if (debitTotal !== creditTotal) {
    throw new SavingsWithdrawalError("Total debit dan kredit jurnal harus seimbang.", 422, "JOURNAL_NOT_BALANCED");
  }
  if (debitTotal !== expectedGross) {
    throw new SavingsWithdrawalError("Total jurnal harus sama dengan saldo tabungan bruto.", 422, "JOURNAL_GROSS_MISMATCH");
  }
  if (bankLines.length !== 1 || bankLines[0].debitCents !== 0 || bankLines[0].creditCents !== expectedBankCredit) {
    throw new SavingsWithdrawalError("Akun sumber wajib dikredit sebesar jumlah transfer bersih ditambah biaya bank.", 422, "JOURNAL_BANK_CREDIT_MISMATCH");
  }
  if (nonBankCredit !== expectedPenalty + expectedOtherDeduction) {
    throw new SavingsWithdrawalError("Total kredit selain akun bank harus sama dengan penalti dan potongan lainnya.", 422, "JOURNAL_NON_BANK_CREDIT_MISMATCH");
  }

  return normalized.map(({ debitCents, creditCents, ...line }) => line);
}

export function createRecordLegacySavingsWithdrawal({
  memberRepository,
  savingsRepository,
  withdrawalRepository,
  expenseRepository,
  accountingGateway,
  proofStorage = { discard: async () => {} },
  clock = () => new Date(),
  random = Math.random,
}) {
  return {
    async execute({ memberId, input = {}, proofFile, actor = {} }) {
      const member = await memberRepository.findForWithdrawalById(memberId);
      if (!member) throw new SavingsWithdrawalError("Anggota tidak ditemukan.", 404, "MEMBER_NOT_FOUND");

      const previousRequest = await withdrawalRepository.findAnyByMember(member._id);
      if (previousRequest && !["rejected", "cancelled"].includes(previousRequest.status)) {
        throw new SavingsWithdrawalError("Anggota sudah memiliki riwayat penutupan tabungan.", 409, "WITHDRAWAL_ALREADY_RECORDED");
      }

      const transferDate = new Date(input.transferDate);
      if (!input.transferDate || Number.isNaN(transferDate.getTime())) {
        throw new SavingsWithdrawalError("Tanggal transfer wajib diisi.", 422, "TRANSFER_DATE_REQUIRED");
      }
      const accountId = normalizeText(input.accountId);
      const paidBy = normalizeText(input.paidBy);
      const reason = normalizeText(input.reason) || "Pencatatan penutupan tabungan lama oleh Finance.";
      const grossAmount = normalizeMoney(input.grossAmount);
      const penaltyAmount = normalizeMoney(input.penaltyAmount);
      const bankFeeAmount = normalizeMoney(input.bankFeeAmount);
      const otherDeductionAmount = normalizeMoney(input.otherDeductionAmount);
      const otherDeductionNote = normalizeText(input.otherDeductionNote);
      if (!accountId || !paidBy || paidBy.length < 3 || !proofFile) {
        throw new SavingsWithdrawalError("Akun pembayaran, nama pengirim, dan bukti transfer wajib diisi.", 422, "LEGACY_PAYMENT_DETAILS_REQUIRED");
      }
      if (otherDeductionAmount > 0 && !otherDeductionNote) {
        throw new SavingsWithdrawalError("Tambahkan catatan untuk menjelaskan potongan lainnya kepada siswa.", 422, "OTHER_DEDUCTION_NOTE_REQUIRED");
      }
      if (otherDeductionNote.length > 500) {
        throw new SavingsWithdrawalError("Catatan potongan lainnya maksimal 500 karakter.", 422, "OTHER_DEDUCTION_NOTE_TOO_LONG");
      }

      const savings = await savingsRepository.findForMember(member._id);
      const scheduleSnapshot = calculateSavingsWithdrawalSnapshot({
        product: member.productId || {},
        upgrade: member.currentUpgradeId,
        savings,
      });
      const resolvedGross = grossAmount || scheduleSnapshot.grossBalance;
      if (resolvedGross <= 0 || penaltyAmount + bankFeeAmount + otherDeductionAmount >= resolvedGross) {
        throw new SavingsWithdrawalError("Nominal saldo/biaya pencairan tidak valid.", 422, "INVALID_LEGACY_PAYOUT");
      }
      const netAmount = resolvedGross - penaltyAmount - bankFeeAmount - otherDeductionAmount;
      const lines = normalizeJournalLines(input.journalLines, {
        grossAmount: resolvedGross,
        penaltyAmount,
        otherDeductionAmount,
        bankAccountId: accountId,
      });
      await expenseRepository.assertSourceCashBankAccount(accountId);
      await expenseRepository.assertAccountsExist(accountId, lines.map((line) => line.accountId));

      const now = clock();
      const requestNumber = `TTP-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}-${random().toString(36).slice(2, 8).toUpperCase().padEnd(6, "0")}`;
      let request;
      let expense;
      let journalEntry;
      try {
        request = await withdrawalRepository.create({
          requestNumber,
          memberId: member._id,
          paidMemberId: member._id,
          memberUuidSnapshot: member.uuid,
          memberNameSnapshot: member.name,
          productId: member.productId?._id || member.productId || null,
          productNameSnapshot: member.productId?.title || "",
          openMemberId: member._id,
          source: "admin_legacy",
          status: "waiting_payment",
          grossAmount: resolvedGross,
          paidPeriodCount: scheduleSnapshot.paidPeriodCount,
          contractPeriodCount: scheduleSnapshot.totalContractPeriods,
          withdrawalType: "admin_legacy",
          penaltyRate: resolvedGross ? penaltyAmount / resolvedGross : 0,
          penaltyAmount,
          otherDeductionAmount,
          otherDeductionNote,
          bankFeeAmount,
          netAmount,
          bankFeeConfirmedAt: now,
          bankNameSnapshot: normalizeText(input.bankName || member.bankName) || "Tidak dicatat",
          accountNumberSnapshot: normalizeText(input.destinationAccountNumber || member.accountNumber) || "Tidak dicatat",
          accountHolderSnapshot: normalizeText(input.destinationAccountHolder || member.accountHolderName || member.name),
          withdrawalMonth: transferDate.getMonth() + 1,
          withdrawalYear: transferDate.getFullYear(),
          reason,
          reviewedBy: actor.id || null,
          reviewedAt: now,
          transitions: [{
            fromStatus: "",
            toStatus: "waiting_payment",
            actorType: "admin",
            actorId: actor.id || null,
            actorName: actor.name || "Finance",
            reason: "Finance mencatat pencairan tabungan lama.",
            createdAt: now,
          }],
        });

        expense = await expenseRepository.create({
          applicantType: "member",
          applicantMemberId: member._id,
          applicantName: member.name,
          applicantUuidSnapshot: member.uuid,
          title: `Tutup Tabungan ${member.name}`,
          dateStart: transferDate,
          dateEnd: transferDate,
          seller: normalizeText(input.destinationAccountHolder || member.accountHolderName || member.name),
          amount: netAmount,
          description: `Pencatatan pencairan tabungan lama. Bruto Rp${resolvedGross}; penalti Rp${penaltyAmount}; potongan lainnya Rp${otherDeductionAmount}; biaya antarbank Rp${bankFeeAmount}.${otherDeductionNote ? ` Catatan potongan: ${otherDeductionNote}.` : ""} Alasan: ${reason}`,
          accountId,
          status: "paid",
          expenseSource: "savings_withdrawal",
          savingsWithdrawalId: request._id,
          paymentProof: proofFile.filename,
          transferDate,
          paidBy,
          paidAt: now,
          createdBy: actor.id || null,
          updatedBy: actor.id || null,
        });
        request.expenseId = expense._id;
        request.paidAt = now;
        request.paidBy = actor.id || null;
        request.transferDate = transferDate;
        request.paymentProofFiles = [proofFile.filename];
        request.status = "paid";
        request.openMemberId = undefined;
        request.transitions.push({
          fromStatus: "waiting_payment",
          toStatus: "paid",
          actorType: "admin",
          actorId: actor.id || null,
          actorName: actor.name || "Finance",
          reason: "Pencatatan pembayaran lama berhasil dibukukan.",
          createdAt: now,
        });
        await withdrawalRepository.save(request);
        await expenseRepository.createPaymentProof(expense._id, proofFile.filename, paidBy);

        journalEntry = await accountingGateway.createSavingsWithdrawalJournalEntry({
          withdrawalId: request._id,
          input: {
            transactionDate: transferDate,
            description: `Pencairan Tabungan Lama — ${member.name}`,
            notes: [
              `Nomor pengajuan: ${requestNumber}`,
              `Anggota: ${member.name} (${member.uuid})`,
              `Saldo bruto: Rp ${resolvedGross}`,
              `Penalti: Rp ${penaltyAmount}`,
              `Potongan lainnya: Rp ${otherDeductionAmount}`,
              ...(otherDeductionNote ? [`Catatan potongan lainnya: ${otherDeductionNote}`] : []),
              `Biaya antarbank: Rp ${bankFeeAmount}`,
              `Diterima anggota: Rp ${netAmount}`,
              `Rekening tujuan: ${request.bankNameSnapshot} · ${request.accountNumberSnapshot} · a.n. ${request.accountHolderSnapshot}`,
              `Nama pengirim: ${paidBy}`,
              `Bukti transfer tersimpan pada Expense ${expense._id}`,
              `Alasan: ${reason}`,
            ].join("\n"),
            lines,
          },
        });
        if (!journalEntry?._id) {
          throw new SavingsWithdrawalError("Jurnal pembukuan gagal dibuat.", 422, "LEGACY_JOURNAL_FAILED");
        }
        request.journalEntryId = journalEntry._id;
        await withdrawalRepository.save(request);
        await memberRepository.markWithdrawalPaid({ memberId: member._id, userId: actor.id, now });
        return { request, expense, journalEntry };
      } catch (error) {
        if (request?._id) await accountingGateway.deleteSavingsWithdrawalJournalEntry(request._id);
        if (expense?._id) await expenseRepository.deleteById(expense._id);
        if (request?._id) await withdrawalRepository.deleteById(request._id);
        await expenseRepository.deleteLines(expense?._id);
        await expenseRepository.deletePaymentProofs(expense?._id);
        await proofStorage.discard(proofFile);
        throw error;
      }
    },
  };
}
