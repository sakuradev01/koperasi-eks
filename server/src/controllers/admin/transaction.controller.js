import fs from "fs";
import mongoose from "mongoose";
import { AccountingTransaction } from "../../models/accountingTransaction.model.js";
import { Invoice } from "../../models/invoice.model.js";
import { JournalEntry } from "../../models/journalEntry.model.js";
import { SavingsWithdrawal } from "../../models/savingsWithdrawal.model.js";
import { TransactionSplit } from "../../models/transactionSplit.model.js";
import { CoaAccount } from "../../models/coaAccount.model.js";
import { CoaMaster } from "../../models/coaMaster.model.js";
import { CoaSubmenu } from "../../models/coaSubmenu.model.js";
import { BankReconciliationItem } from "../../models/bankReconciliationItem.model.js";
import { BankReconciliation } from "../../models/bankReconciliation.model.js";
import { resolveUploadedFilePath } from "../../utils/uploadsDir.js";
import { updateAccountBalance } from "../../services/accountBalance.service.js";
import {
  buildTransactionListFilter,
  buildTransactionSort,
  buildRunningBalanceHistoryFilter,
  normalizeTransactionPagination,
} from "../../utils/transactionQuery.js";
import { buildTransactionDrilldown } from "../../utils/transactionDrilldown.js";
import {
  calculateRunningBalances,
  calculateRunningBalancesFromMovements,
} from "../../utils/runningBalance.js";
import { normalBalanceMovement } from "../../utils/accountingReportMath.js";

const BANK_ACCOUNT_SUBMENUS = new Set(["Bank Accounts", "Cash and Bank"]);

function isBankAccount(account) {
  const masterName = account?.submenuId?.masterId?.masterName || "Assets";
  const submenuName = account?.submenuId?.submenuName || "";
  if (masterName !== "Assets" || !BANK_ACCOUNT_SUBMENUS.has(submenuName)) return false;
  if (submenuName === "Bank Accounts") return true;

  // The legacy COA combines cash and bank in one submenu. Exclude cash-ledger
  // accounts there while keeping named bank accounts eligible for a balance.
  return /\b(bank|bca|bni|bri|btn|cimb|bsi|mandiri|danamon|ocbc|jago|seabank)\b/i.test(
    String(account?.accountName || ""),
  );
}

function getBankAccountIds(accounts = [], submenus = [], masters = []) {
  const masterNames = new Map(masters.map((master) => [String(master._id), master.masterName]));
  const submenuById = new Map(submenus.map((submenu) => [String(submenu._id), submenu]));

  return new Set(accounts.flatMap((account) => {
    const submenu = submenuById.get(String(account.submenuId || ""));
    const masterName = masterNames.get(String(submenu?.masterId || "")) || "Assets";
    return isBankAccount({
      ...account,
      submenuId: { submenuName: submenu?.submenuName, masterId: { masterName } },
    }) ? [String(account._id)] : [];
  }));
}

function normalizeMatchText(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function sameUtcDay(left, right) {
  const leftDate = new Date(left);
  const rightDate = new Date(right);
  return Number.isFinite(leftDate.getTime())
    && Number.isFinite(rightDate.getTime())
    && leftDate.getUTCFullYear() === rightDate.getUTCFullYear()
    && leftDate.getUTCMonth() === rightDate.getUTCMonth()
    && leftDate.getUTCDate() === rightDate.getUTCDate();
}

function amountInCents(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(Math.abs(amount) * 100) : 0;
}

/**
 * Identify only journal bank lines that have a matching bank transaction for
 * the same legacy savings withdrawal. Withdrawal journals without a matching
 * transaction remain part of the ledger.
 */
async function findPairedSavingsWithdrawalJournalLines(journalEntries = [], bankAccountIds = new Set()) {
  const linkedEntries = journalEntries.filter((entry) => entry.savingsWithdrawalId);
  if (!linkedEntries.length || !bankAccountIds.size) return new Map();

  const withdrawals = await SavingsWithdrawal.find({
    _id: { $in: linkedEntries.map((entry) => entry.savingsWithdrawalId) },
  })
    .select("_id memberId memberUuidSnapshot memberNameSnapshot")
    .lean();
  const withdrawalById = new Map(withdrawals.map((withdrawal) => [String(withdrawal._id), withdrawal]));
  const descriptors = [];

  for (const entry of linkedEntries) {
    const withdrawal = withdrawalById.get(String(entry.savingsWithdrawalId));
    if (!withdrawal) continue;

    for (const line of entry.lines || []) {
      const accountId = String(line.accountId || "");
      const signedAmount = (Number(line.debit) || 0) - (Number(line.credit) || 0);
      if (!bankAccountIds.has(accountId) || signedAmount >= 0) continue;

      const timestamp = new Date(entry.transactionDate).getTime();
      if (!Number.isFinite(timestamp)) continue;
      const date = new Date(timestamp);
      const dayStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      const cents = amountInCents(signedAmount);
      descriptors.push({
        entry,
        line,
        accountId,
        withdrawal,
        cents,
        dayStart,
        dayEnd,
      });
    }
  }

  if (!descriptors.length) return new Map();

  const dateAndAmountClauses = descriptors.map((descriptor) => ({
    accountId: new mongoose.Types.ObjectId(descriptor.accountId),
    transactionDate: { $gte: descriptor.dayStart, $lt: descriptor.dayEnd },
    amount: {
      $gte: Math.max(0, descriptor.cents - 1) / 100,
      $lte: (descriptor.cents + 1) / 100,
    },
  }));
  const transactions = await AccountingTransaction.find({
    accountId: { $in: [...new Set(descriptors.map((row) => row.accountId))].map((id) => new mongoose.Types.ObjectId(id)) },
    transactionType: "Withdrawal",
    $or: [
      { savingsWithdrawalId: { $in: linkedEntries.map((entry) => entry.savingsWithdrawalId) } },
      ...dateAndAmountClauses,
    ],
  })
    .select("_id accountId savingsWithdrawalId customerId transactionDate transactionType amount description notes")
    .lean();

  const matchedTransactionIds = new Set();
  const pairedLines = new Map();
  for (const descriptor of descriptors) {
    const candidates = transactions.filter((transaction) => (
      String(transaction.accountId) === descriptor.accountId
      && transaction.transactionType === "Withdrawal"
      && sameUtcDay(transaction.transactionDate, descriptor.entry.transactionDate)
      && amountInCents(transaction.amount) === descriptor.cents
    ));
    const explicitMatches = candidates.filter((transaction) => (
      String(transaction.savingsWithdrawalId || "") === String(descriptor.withdrawal._id)
    ));
    const memberId = String(descriptor.withdrawal.memberId || "");
    const identityMatches = candidates.filter((transaction) => {
      if (String(transaction.customerId || "") === memberId && memberId) return true;
      const transactionText = normalizeMatchText(`${transaction.description || ""} ${transaction.notes || ""}`);
      const uuid = normalizeMatchText(descriptor.withdrawal.memberUuidSnapshot);
      const name = normalizeMatchText(descriptor.withdrawal.memberNameSnapshot);
      return (uuid.length >= 5 && transactionText.includes(uuid))
        || (name.length >= 5 && transactionText.includes(name));
    });
    const matches = explicitMatches.length ? explicitMatches : identityMatches;
    if (matches.length !== 1 || matchedTransactionIds.has(String(matches[0]._id))) continue;

    matchedTransactionIds.add(String(matches[0]._id));
    pairedLines.set(`${descriptor.entry._id}:${descriptor.line._id}`, {
      entryId: String(descriptor.entry._id),
      accountId: descriptor.accountId,
      transactionId: String(matches[0]._id),
    });
  }

  return pairedLines;
}

async function calculateJournalEntryRunningBalances(journalRows = []) {
  const accountDetails = new Map();
  const visibleLines = journalRows.flatMap((row) => {
    const lines = (row.journalLines || []).filter((line) => (
      !row.journalLineId || String(line._id) === String(row.journalLineId)
    ));
    return lines.flatMap((line) => {
      const account = line.accountId;
      const accountId = String(account?._id || account || "");
      if (!mongoose.Types.ObjectId.isValid(accountId) || !isBankAccount(account)) return [];
      const masterName = account?.submenuId?.masterId?.masterName || "Assets";
      accountDetails.set(accountId, {
        accountName: account?.accountName || "Account",
        accountCode: account?.accountCode || "",
        currency: account?.currency || "Rp",
        masterName,
      });
      return [{ accountId, transactionDate: row.transactionDate }];
    });
  });

  const accountIds = [...accountDetails.keys()];
  if (!accountIds.length) return new Map();

  const objectIds = accountIds.map((id) => new mongoose.Types.ObjectId(id));
  const earliestTimestamp = visibleLines.reduce((earliest, line) => {
    const timestamp = new Date(line.transactionDate).getTime();
    return Number.isFinite(timestamp) ? Math.min(earliest, timestamp) : earliest;
  }, Number.POSITIVE_INFINITY);
  const historyDateFilter = Number.isFinite(earliestTimestamp)
    ? { transactionDate: { $gte: new Date(earliestTimestamp) } }
    : {};
  const accountFilter = { accountId: { $in: objectIds } };

  const [transactionTotals, transactionHistory, journalTotals, journalHistory, linkedWithdrawalJournalEntries] = await Promise.all([
    AccountingTransaction.aggregate([
      { $match: accountFilter },
      {
        $group: {
          _id: "$accountId",
          balance: {
            $sum: {
              $switch: {
                branches: [
                  { case: { $eq: ["$transactionType", "Deposit"] }, then: { $abs: "$amount" } },
                  { case: { $eq: ["$transactionType", "Withdrawal"] }, then: { $multiply: [-1, { $abs: "$amount" }] } },
                ],
                default: 0,
              },
            },
          },
        },
      },
    ]),
    AccountingTransaction.find({ ...accountFilter, ...historyDateFilter })
      .select("_id accountId transactionDate createdAt transactionType amount")
      .lean(),
    JournalEntry.aggregate([
      { $unwind: "$lines" },
      { $match: { "lines.accountId": { $in: objectIds } } },
      {
        $group: {
          _id: "$lines.accountId",
          debit: { $sum: { $ifNull: ["$lines.debit", 0] } },
          credit: { $sum: { $ifNull: ["$lines.credit", 0] } },
        },
      },
    ]),
    JournalEntry.find({ "lines.accountId": { $in: objectIds }, ...historyDateFilter })
      .select("_id savingsWithdrawalId transactionDate createdAt lines._id lines.accountId lines.debit lines.credit")
      .lean(),
    JournalEntry.find({
      savingsWithdrawalId: { $type: "objectId" },
      "lines.accountId": { $in: objectIds },
    })
      .select("_id savingsWithdrawalId transactionDate lines._id lines.accountId lines.debit lines.credit")
      .lean(),
  ]);

  const pairedJournalLines = await findPairedSavingsWithdrawalJournalLines(
    linkedWithdrawalJournalEntries,
    new Set(accountIds),
  );

  const ledgerBalances = new Map(accountIds.map((id) => [id, 0]));
  for (const row of transactionTotals) {
    ledgerBalances.set(String(row._id), (ledgerBalances.get(String(row._id)) || 0) + (Number(row.balance) || 0));
  }
  for (const row of journalTotals) {
    const accountId = String(row._id);
    const masterName = accountDetails.get(accountId)?.masterName || "Assets";
    const normalBalance = normalBalanceMovement(masterName, row.debit, row.credit);
    ledgerBalances.set(accountId, (ledgerBalances.get(accountId) || 0) + normalBalance);
  }
  for (const entry of linkedWithdrawalJournalEntries) {
    for (const line of entry.lines || []) {
      if (!pairedJournalLines.has(`${entry._id}:${line._id}`)) continue;
      const accountId = String(line.accountId || "");
      const masterName = accountDetails.get(accountId)?.masterName || "Assets";
      const duplicatedMovement = normalBalanceMovement(masterName, line.debit, line.credit);
      ledgerBalances.set(accountId, (ledgerBalances.get(accountId) || 0) - duplicatedMovement);
    }
  }

  const journalHistoryRows = journalHistory.flatMap((entry) => (entry.lines || []).flatMap((line) => {
    const accountId = String(line.accountId || "");
    if (pairedJournalLines.has(`${entry._id}:${line._id}`)) return [];
    if (!ledgerBalances.has(accountId)) return [];
    const masterName = accountDetails.get(accountId)?.masterName || "Assets";
    const signedAmount = normalBalanceMovement(masterName, line.debit, line.credit);
    return [{
      _id: `journal:${entry._id}:${line._id}`,
      journalEntryId: String(entry._id),
      accountId,
      transactionDate: entry.transactionDate,
      createdAt: entry.createdAt,
      signedAmount,
      amount: Math.abs(signedAmount),
    }];
  }));

  const groupedJournalHistory = new Map();
  for (const row of journalHistoryRows) {
    const accountId = String(row.accountId);
    const entryId = row.journalEntryId;
    const key = `${entryId}:${accountId}`;
    const signedAmount = row.signedAmount;
    const existing = groupedJournalHistory.get(key);
    if (existing) {
      existing.signedAmount += signedAmount;
      continue;
    }
    groupedJournalHistory.set(key, {
      _id: `journal:${entryId}:${accountId}`,
      accountId,
      transactionDate: row.transactionDate,
      createdAt: row.createdAt,
      signedAmount,
    });
  }

  const runningBalances = calculateRunningBalances({
    ledgerBalances: [...ledgerBalances].map(([_id, balance]) => ({ _id, balance })),
    historyRows: [
      ...transactionHistory,
      ...[...groupedJournalHistory.values()].map((row) => ({
        ...row,
        transactionType: row.signedAmount >= 0 ? "Deposit" : "Withdrawal",
        amount: Math.abs(row.signedAmount),
      })),
    ],
  });
  for (const pairedLine of pairedJournalLines.values()) {
    const transactionBalance = runningBalances.get(pairedLine.transactionId);
    if (transactionBalance !== undefined) {
      runningBalances.set(`journal:${pairedLine.entryId}:${pairedLine.accountId}`, transactionBalance);
    }
  }
  return runningBalances;
}

function normalizeNullable(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "null" || trimmed === "undefined") return null;
    return trimmed;
  }
  return value;
}

function normalizeBooleanish(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  return ["1", "true", "yes", "on"].includes(normalized);
}

function normalizeTransactionType(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "deposit") return "Deposit";
  if (normalized === "withdrawal") return "Withdrawal";
  if (normalized === "journal entry" || normalized === "journal_entry") return "Journal Entry";
  return String(value || "").trim();
}

function firstQueryValue(query, keys) {
  for (const key of keys) {
    const rawValue = Array.isArray(query?.[key]) ? query[key][0] : query?.[key];
    const value = normalizeNullable(rawValue);
    if (value !== null) return value;
  }
  return null;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function signedCategoryMovement(masterName, transactionType, amount) {
  const money = Math.abs(Number(amount) || 0);
  if (masterName === "Income") return transactionType === "Deposit" ? money : -money;
  if (masterName === "Expenses") return transactionType === "Withdrawal" ? money : -money;
  if (["Assets", "Expenses"].includes(masterName)) {
    return transactionType === "Deposit" ? money : -money;
  }
  return transactionType === "Deposit" ? -money : money;
}

function categoryClauseKey(clause) {
  return `${clause.categoryType}:${String(clause.categoryId)}`;
}

async function resolveCategoryClauses({ categoryId, categoryType, categoryName, partialName = false }) {
  const clauses = [];
  const addClause = (id, type) => {
    if (!id || !type) return;
    const clause = { categoryId: id, categoryType: type };
    if (!clauses.some((item) => categoryClauseKey(item) === categoryClauseKey(clause))) {
      clauses.push(clause);
    }
  };

  const allowedTypes = ["master", "submenu", "account"];
  const requestedType = allowedTypes.includes(categoryType) ? categoryType : null;
  if (categoryId) {
    if (requestedType) addClause(categoryId, requestedType);
    else allowedTypes.forEach((type) => addClause(categoryId, type));

    // Profit & Loss account rows also inherit transactions posted directly to
    // their parent submenu, matching the report aggregation semantics.
    if (requestedType === "account") {
      const account = await CoaAccount.findById(categoryId).select("submenuId").lean();
      if (account?.submenuId) addClause(account.submenuId, "submenu");
    }
    return clauses;
  }

  if (!categoryName) return clauses;

  const escapedName = escapeRegExp(categoryName);
  const nameMatcher = new RegExp(partialName ? escapedName : `^${escapedName}$`, "i");
  const searches = [];
  if (!requestedType || requestedType === "master") {
    searches.push(
      CoaMaster.find({ masterName: nameMatcher }).select("_id").lean()
        .then((rows) => rows.map((row) => ({ row, type: "master" })))
    );
  }
  if (!requestedType || requestedType === "submenu") {
    searches.push(
      CoaSubmenu.find({ submenuName: nameMatcher }).select("_id").lean()
        .then((rows) => rows.map((row) => ({ row, type: "submenu" })))
    );
  }
  if (!requestedType || requestedType === "account") {
    searches.push(
      CoaAccount.find({ accountName: nameMatcher }).select("_id").lean()
        .then((rows) => rows.map((row) => ({ row, type: "account" })))
    );
  }

  const matches = (await Promise.all(searches)).flat();
  matches.forEach(({ row, type }) => addClause(row._id, type));
  return clauses;
}

async function resolveJournalAccountIds(clauses) {
  const accountIds = new Set();
  const submenuIds = new Set();
  const masterIds = new Set();
  for (const clause of clauses || []) {
    if (clause.categoryType === "account") accountIds.add(String(clause.categoryId));
    else if (clause.categoryType === "submenu") submenuIds.add(String(clause.categoryId));
    else if (clause.categoryType === "master") masterIds.add(String(clause.categoryId));
  }
  if (masterIds.size) {
    const submenus = await CoaSubmenu.find({ masterId: { $in: [...masterIds] } }).select("_id").lean();
    for (const submenu of submenus) submenuIds.add(String(submenu._id));
  }
  if (submenuIds.size) {
    const accounts = await CoaAccount.find({ submenuId: { $in: [...submenuIds] } }).select("_id").lean();
    for (const account of accounts) accountIds.add(String(account._id));
  }
  return [...accountIds];
}

function compareRowsBySort(a, b, sort) {
  if (
    a.displayPairedJournal
    && b.displayPairedJournal
    && String(a.journalEntryId) === String(b.journalEntryId)
  ) {
    return Number(a.journalDisplayOrder || 0) - Number(b.journalDisplayOrder || 0);
  }

  for (const [field, direction] of Object.entries(sort || {})) {
    let left;
    let right;
    if (field === "_id") {
      left = String(a.entryType === "journal_entry" ? a.journalEntryId : a._id);
      right = String(b.entryType === "journal_entry" ? b.journalEntryId : b._id);
    } else {
      left = field === "amount" ? Number(a.amount || 0) : a[field];
      right = field === "amount" ? Number(b.amount || 0) : b[field];
    }
    if (field === "transactionDate" || field === "createdAt") {
      left = new Date(left || 0).getTime();
      right = new Date(right || 0).getTime();
    }
    if (left === right) continue;
    const comparison = typeof left === "number" && typeof right === "number"
      ? left - right
      : String(left ?? "").localeCompare(String(right ?? ""), undefined, { sensitivity: "base" });
    if (comparison) return comparison * direction;
  }
  if (String(a.journalEntryId || "") === String(b.journalEntryId || "")) {
    const displayOrder = Number(a.journalDisplayOrder) - Number(b.journalDisplayOrder);
    if (Number.isFinite(displayOrder) && displayOrder !== 0) return displayOrder;
  }
  return String(a._id).localeCompare(String(b._id));
}

function buildPairedWithdrawalJournalLines(lines = []) {
  const debitLines = lines.filter((line) => Number(line.debit || 0) > 0 && Number(line.credit || 0) === 0);
  const creditLines = lines.filter((line) => Number(line.credit || 0) > 0 && Number(line.debit || 0) === 0);
  const debitTotalCents = debitLines.reduce((sum, line) => sum + Math.round(Number(line.debit || 0) * 100), 0);
  const creditTotalCents = creditLines.reduce((sum, line) => sum + Math.round(Number(line.credit || 0) * 100), 0);

  if (debitLines.length !== 1 || creditLines.length < 2 || debitTotalCents !== creditTotalCents) return lines;

  const debitLine = debitLines[0];
  return creditLines.flatMap((creditLine, pairIndex) => [
    {
      ...debitLine,
      debit: Number(creditLine.credit || 0),
      credit: 0,
      _displaySide: "Debit",
      _displayOrder: pairIndex * 2,
      _displayPairIndex: pairIndex,
    },
    {
      ...creditLine,
      _displaySide: "Credit",
      _displayOrder: pairIndex * 2 + 1,
      _displayPairIndex: pairIndex,
    },
  ]);
}

function normalizeSplits(rawSplits) {
  if (Array.isArray(rawSplits)) return rawSplits;
  if (!rawSplits) return [];

  if (typeof rawSplits === "string") {
    try {
      const parsed = JSON.parse(rawSplits);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function normalizeSplitRows(rawSplits) {
  return normalizeSplits(rawSplits)
    .map((item) => {
      const amount = Math.abs(parseFloat(item.amount ?? item.split_amount ?? 0)) || 0;
      const categoryId = normalizeNullable(item.categoryId ?? item.category_id);
      const categoryType = normalizeNullable(item.categoryType ?? item.category_type) || "account";
      const description = item.description ?? item.notes ?? "";

      return {
        amount,
        categoryId,
        categoryType,
        description,
      };
    })
    .filter((item) => item.amount > 0);
}

function getUploadedReceiptFile(req) {
  if (req.file) return req.file;
  if (req.files?.receiptFile?.[0]) return req.files.receiptFile[0];
  if (req.files?.receipt_file?.[0]) return req.files.receipt_file[0];
  return null;
}

function removeReceiptFile(storedValue) {
  if (!storedValue) return;

  const candidatePaths = [
    resolveUploadedFilePath(storedValue, { defaultSubdir: "transactions" }),
    resolveUploadedFilePath(`/upload/transactions/${storedValue}`),
    resolveUploadedFilePath(`/uploads/transactions/${storedValue}`),
  ].filter(Boolean);

  for (const fullPath of candidatePaths) {
    try {
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
        return;
      }
    } catch {
      // ignore cleanup errors so transaction flow is not blocked
    }
  }
}

/**
 * Helper: resolve category name from categoryId + categoryType
 */
async function resolveCategoryName(categoryId, categoryType) {
  if (!categoryId || !categoryType) return null;
  try {
    if (categoryType === "master") {
      const m = await CoaMaster.findById(categoryId);
      return m ? m.masterName : null;
    } else if (categoryType === "submenu") {
      const s = await CoaSubmenu.findById(categoryId);
      return s ? s.submenuName : null;
    } else if (categoryType === "account") {
      const a = await CoaAccount.findById(categoryId);
      return a ? a.accountName : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * List all transactions
 */
export const getTransactions = async (req, res) => {
  try {
    const account = firstQueryValue(req.query, ["account"]);
    const accountNameFilter = firstQueryValue(req.query, ["filter_account_name", "filter_account", "accountName"]);
    const dateFrom = firstQueryValue(req.query, ["filter_date_from", "date_from", "dateFrom"]);
    const dateTo = firstQueryValue(req.query, ["filter_date_to", "date_to", "dateTo"]);
    const requestedCategoryId = firstQueryValue(req.query, ["filter_category_id", "category_id", "categoryId"]);
    const categoryType = firstQueryValue(req.query, ["filter_category_type", "category_type", "categoryType"]);
    const categoryName = firstQueryValue(req.query, ["filter_category", "category", "categoryName"]);
    const pageCategoryName = firstQueryValue(req.query, ["filter_category_name", "filterCategoryName"]);
    const description = (firstQueryValue(req.query, ["description"]) || "").slice(0, 120);
    const searchText = (firstQueryValue(req.query, ["search"]) || "").slice(0, 120);
    const transactionType = normalizeTransactionType(firstQueryValue(req.query, ["transactionType", "type"]));
    const reviewed = firstQueryValue(req.query, ["reviewed"]);
    const excludeLinkedWithdrawalJournals = ["true", "1"].includes(
      String(firstQueryValue(req.query, ["exclude_linked_withdrawal_journals", "excludeLinkedWithdrawalJournals"]) || "").toLowerCase(),
    );
    const amountMin = firstQueryValue(req.query, ["amountMin", "amount_min"]);
    const amountMax = firstQueryValue(req.query, ["amountMax", "amount_max"]);
    const categoryId = requestedCategoryId && mongoose.Types.ObjectId.isValid(requestedCategoryId)
      ? requestedCategoryId
      : null;
    const { page, limit, isAll } = normalizeTransactionPagination(req.query.page, req.query.limit);
    const sort = buildTransactionSort(firstQueryValue(req.query, ["sortBy", "sort_by"]));

    const categoryFilterActive = !!(requestedCategoryId || categoryName);
    const categoryClauses = await resolveCategoryClauses({ categoryId, categoryType, categoryName });
    const splitTransactionIds = categoryClauses.length
      ? await TransactionSplit.find({ $or: categoryClauses }).distinct("transactionId")
      : [];
    const pageCategoryFilterActive = !!pageCategoryName;
    const pageCategoryClauses = pageCategoryFilterActive
      ? await resolveCategoryClauses({ categoryName: pageCategoryName })
      : [];
    const pageSplitTransactionIds = pageCategoryClauses.length
      ? await TransactionSplit.find({ $or: pageCategoryClauses }).distinct("transactionId")
      : [];
    const accountFilterActive = !!accountNameFilter;
    const accountIds = accountFilterActive
      ? await CoaAccount.find({ accountName: accountNameFilter.slice(0, 120) }).distinct("_id")
      : [];

    const searchClauses = [];
    if (searchText) {
      const searchPattern = new RegExp(escapeRegExp(searchText), "i");
      const [searchAccounts, searchCategoryClauses] = await Promise.all([
        CoaAccount.find({ accountName: searchPattern }).select("_id").lean(),
        resolveCategoryClauses({ categoryName: searchText, partialName: true }),
      ]);
      searchClauses.push({ description: searchPattern }, { senderName: searchPattern });
      if (searchAccounts.length > 0) {
        searchClauses.push({ accountId: { $in: searchAccounts.map((row) => row._id) } });
      }
      if (searchCategoryClauses.length > 0) {
        searchClauses.push(...searchCategoryClauses.map(({ categoryId: id, categoryType: type }) => ({
          categoryId: id,
          categoryType: type,
        })));
        const searchSplitTransactionIds = await TransactionSplit.find({ $or: searchCategoryClauses })
          .distinct("transactionId");
        if (searchSplitTransactionIds.length > 0) {
          searchClauses.push({ _id: { $in: searchSplitTransactionIds } });
        }
      }
      if (/^-?\d+(?:\.\d+)?$/.test(searchText)) {
        searchClauses.push({ amount: Number(searchText) });
      }
    }

    const pageCategoryFilter = {
      clauses: pageCategoryClauses,
      splitTransactionIds: pageSplitTransactionIds,
      active: pageCategoryFilterActive,
    };
    const hasPageCategoryFilter = pageCategoryFilterActive;
    const categoryMovementClauses = categoryClauses.length ? categoryClauses : pageCategoryClauses;
    const categoryMovementSplitIds = splitTransactionIds.length ? splitTransactionIds : pageSplitTransactionIds;
    const categoryAccountIds = [
      ...new Set(
        categoryMovementClauses
          .filter((clause) => clause.categoryType === "account")
          .map((clause) => String(clause.categoryId)),
      ),
    ];
    const filter = buildTransactionListFilter({
      account,
      dateFrom,
      dateTo,
      accountIds,
      accountFilterActive,
      transactionType,
      description,
      reviewed,
      amountMin,
      amountMax,
      categoryClauses,
      splitTransactionIds,
      categoryFilterActive,
      additionalCategoryFilters: hasPageCategoryFilter ? [pageCategoryFilter] : [],
      searchClauses,
    });

    // List read: paginate + batch enrich (no per-row N+1)
    const includeTransactions = transactionType !== "Journal Entry";
    const includeJournalEntries = !["Deposit", "Withdrawal"].includes(transactionType) && !reviewed;
    const transactionFilter = includeTransactions ? filter : { ...filter, _id: { $in: [] } };
    const transactionQuery = AccountingTransaction.find(transactionFilter)
      .populate("accountId", "accountName accountCode currency balance")
      .populate("salesTaxId", "taxName abbreviation taxRate")
      .populate("customerId", "name uuid email")
      .sort(sort);
    if (!isAll) transactionQuery.limit(page * limit);

    const [totalTransactionItems, transactions] = await Promise.all([
      includeTransactions ? AccountingTransaction.countDocuments(filter) : 0,
      transactionQuery.lean(),
    ]);

    const txnIds = transactions.map((t) => t._id);
    const splitTxnIds = transactions.filter((t) => t.isSplit).map((t) => t._id);
    const displayAccountIds = [
      ...new Set(
        transactions
          .map((txn) => (txn.accountId && typeof txn.accountId === "object" ? txn.accountId._id : txn.accountId))
          .filter(Boolean)
          .map((accountId) => String(accountId)),
      ),
    ];
    const runningBalanceHistoryFilter = categoryAccountIds.length
      ? null
      : buildRunningBalanceHistoryFilter(displayAccountIds, transactions);
    const ledgerAccountIds = (categoryAccountIds.length ? [] : displayAccountIds)
      .filter((accountId) => mongoose.Types.ObjectId.isValid(accountId))
      .map((accountId) => new mongoose.Types.ObjectId(accountId));

    const [
      allSplits,
      reconItems,
      masters,
      submenus,
      accounts,
      ledgerBalances,
      historyRows,
      journalLedgerEntries,
      categoryDirectHistory,
      categorySplitParents,
      categorySplitRows,
    ] = await Promise.all([
      splitTxnIds.length
        ? TransactionSplit.find({ transactionId: { $in: splitTxnIds } })
            .sort({ createdAt: 1, _id: 1 })
            .lean()
        : [],
      txnIds.length
        ? BankReconciliationItem.find({
            transactionId: { $in: txnIds },
            isMatched: true,
          })
            .select("transactionId")
            .lean()
        : [],
      CoaMaster.find({}).select("_id masterName").lean(),
      CoaSubmenu.find({}).select("_id submenuName masterId").lean(),
      CoaAccount.find({}).select("_id accountName submenuId").lean(),
      ledgerAccountIds.length
        ? AccountingTransaction.aggregate([
            { $match: { accountId: { $in: ledgerAccountIds } } },
            {
              $group: {
                _id: "$accountId",
                balance: {
                  $sum: {
                    $switch: {
                      branches: [
                        {
                          case: { $eq: ["$transactionType", "Deposit"] },
                          then: { $abs: "$amount" },
                        },
                        {
                          case: { $eq: ["$transactionType", "Withdrawal"] },
                          then: { $multiply: [-1, { $abs: "$amount" }] },
                        },
                      ],
                      default: 0,
                    },
                  },
                },
              },
            },
          ])
        : [],
      runningBalanceHistoryFilter
        ? AccountingTransaction.find(runningBalanceHistoryFilter)
            .select("_id accountId transactionDate createdAt transactionType amount")
            .sort({ transactionDate: -1, createdAt: -1, _id: -1 })
            .lean()
        : [],
      ledgerAccountIds.length && !categoryAccountIds.length
        ? JournalEntry.find({ "lines.accountId": { $in: ledgerAccountIds } })
            .select("_id savingsWithdrawalId transactionDate createdAt lines._id lines.accountId lines.debit lines.credit")
            .lean()
        : [],
      categoryAccountIds.length && categoryMovementClauses.length
        ? AccountingTransaction.find({
            $and: [
              { $or: categoryMovementClauses },
              { $or: [{ isSplit: false }, { isSplit: null }, { isSplit: { $exists: false } }] },
            ],
          })
            .select("_id categoryId categoryType transactionDate createdAt transactionType amount")
            .lean()
        : [],
      categoryAccountIds.length && categoryMovementSplitIds.length
        ? AccountingTransaction.find({ _id: { $in: categoryMovementSplitIds } })
            .select("_id transactionDate createdAt transactionType")
            .lean()
        : [],
      categoryAccountIds.length && categoryMovementSplitIds.length
        ? TransactionSplit.find({
            transactionId: { $in: categoryMovementSplitIds },
            categoryType: "account",
            categoryId: { $in: categoryAccountIds },
          })
            .select("transactionId categoryId amount")
            .lean()
        : [],
    ]);

    const pairedJournalLines = await findPairedSavingsWithdrawalJournalLines(
      journalLedgerEntries,
      getBankAccountIds(accounts, submenus, masters),
    );
    const ledgerBalanceByAccount = new Map(ledgerBalances.map((row) => [String(row._id), Number(row.balance) || 0]));
    const journalHistoryRows = [];
    for (const entry of journalLedgerEntries) {
      for (const line of entry.lines || []) {
        if (pairedJournalLines.has(`${entry._id}:${line._id}`)) continue;
        const accountId = String(line.accountId);
        if (!ledgerBalanceByAccount.has(accountId)) continue;
        const debit = Number(line.debit) || 0;
        const credit = Number(line.credit) || 0;
        const signedAmount = debit - credit;
        ledgerBalanceByAccount.set(accountId, ledgerBalanceByAccount.get(accountId) + signedAmount);
        journalHistoryRows.push({
          _id: `journal:${entry._id}:${line._id}`,
          accountId,
          transactionDate: entry.transactionDate,
          createdAt: entry.createdAt,
          transactionType: signedAmount >= 0 ? "Deposit" : "Withdrawal",
          amount: Math.abs(signedAmount),
        });
      }
    }
    const runningBalances = calculateRunningBalances({
      ledgerBalances: [...ledgerBalanceByAccount].map(([_id, balance]) => ({ _id, balance })),
      historyRows: [...historyRows, ...journalHistoryRows],
    });

    const masterMap = new Map(masters.map((m) => [String(m._id), m.masterName]));
    const submenuMap = new Map(submenus.map((s) => [String(s._id), s.submenuName]));
    const accountMap = new Map(accounts.map((a) => [String(a._id), a.accountName]));
    const submenuMasterMap = new Map(
      submenus.map((submenu) => [String(submenu._id), masterMap.get(String(submenu.masterId)) || null]),
    );
    const accountMasterMap = new Map(
      accounts.map((accountRow) => [
        String(accountRow._id),
        submenuMasterMap.get(String(accountRow.submenuId)) || null,
      ]),
    );

    const categoryMovements = [];
    for (const transaction of categoryDirectHistory) {
      categoryMovements.push({
        transactionId: transaction._id,
        transactionDate: transaction.transactionDate,
        createdAt: transaction.createdAt,
        signedAmount: signedCategoryMovement(
          transaction.categoryType === "submenu"
            ? submenuMasterMap.get(String(transaction.categoryId))
            : accountMasterMap.get(String(transaction.categoryId)),
          transaction.transactionType,
          transaction.amount,
        ),
      });
    }

    const categorySplitParentMap = new Map(
      categorySplitParents.map((transaction) => [String(transaction._id), transaction]),
    );
    for (const split of categorySplitRows) {
      const parent = categorySplitParentMap.get(String(split.transactionId));
      if (!parent) continue;
      categoryMovements.push({
        transactionId: parent._id,
        transactionDate: parent.transactionDate,
        createdAt: parent.createdAt,
        signedAmount: signedCategoryMovement(
          accountMasterMap.get(String(split.categoryId)),
          parent.transactionType,
          split.amount,
        ),
      });
    }

    const categoryRunningBalances = categoryAccountIds.length
      ? calculateRunningBalancesFromMovements({ movementRows: categoryMovements })
      : new Map();
    const nameFor = (categoryId, categoryType) => {
      if (!categoryId) return null;
      const id = String(categoryId);
      if (categoryType === "master") return masterMap.get(id) || null;
      if (categoryType === "submenu") return submenuMap.get(id) || null;
      if (categoryType === "account") return accountMap.get(id) || null;
      return accountMap.get(id) || submenuMap.get(id) || masterMap.get(id) || null;
    };

    const splitsByTxn = new Map();
    for (const sp of allSplits) {
      const key = String(sp.transactionId);
      if (!splitsByTxn.has(key)) splitsByTxn.set(key, []);
      splitsByTxn.get(key).push({
        ...sp,
        categoryName: nameFor(sp.categoryId, sp.categoryType),
      });
    }

    const reconciledSet = new Set(
      reconItems.map((r) => String(r.transactionId)),
    );

    const enriched = transactions.map((txn) => {
      const obj = { ...txn };
      obj.categoryName = nameFor(obj.categoryId, obj.categoryType);
      obj.splitCategories = obj.isSplit
        ? splitsByTxn.get(String(obj._id)) || []
        : [];
      if (categoryFilterActive) {
        const drilldown = buildTransactionDrilldown({
          transaction: obj,
          splits: obj.splitCategories,
          categoryClauses,
          categoryFilterActive,
        });
        obj.drilldownAmount = drilldown.amount;
        obj.drilldownSplits = drilldown.splits;
      }
      const runningBalanceMap = categoryAccountIds.length ? categoryRunningBalances : runningBalances;
      obj.runningBalance = runningBalanceMap.has(String(obj._id))
        ? runningBalanceMap.get(String(obj._id))
        : null;
      obj.isReconciled = reconciledSet.has(String(obj._id));
      return obj;
    });

    let journalRows = [];
    if (includeJournalEntries) {
      const journalConditions = [];
      const startDate = dateFrom ? new Date(dateFrom) : null;
      const endDate = dateTo ? new Date(dateTo) : null;
      if (startDate && !Number.isNaN(startDate.getTime())) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) startDate.setUTCHours(0, 0, 0, 0);
      }
      if (endDate && !Number.isNaN(endDate.getTime())) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) endDate.setUTCHours(23, 59, 59, 999);
      }
      if ((startDate && !Number.isNaN(startDate.getTime())) || (endDate && !Number.isNaN(endDate.getTime()))) {
        const transactionDate = {};
        if (startDate && !Number.isNaN(startDate.getTime())) transactionDate.$gte = startDate;
        if (endDate && !Number.isNaN(endDate.getTime())) transactionDate.$lte = endDate;
        journalConditions.push({ transactionDate });
      }
      if (account) journalConditions.push({ "lines.accountId": account });
      if (accountFilterActive) {
        journalConditions.push(accountIds.length
          ? { "lines.accountId": { $in: accountIds } }
          : { _id: { $in: [] } });
      }

      const categoryGroups = [];
      if (categoryFilterActive) {
        const journalClauses = categoryType === "account" && categoryId
          ? categoryClauses.filter((clause) => clause.categoryType === "account" && String(clause.categoryId) === String(categoryId))
          : categoryClauses;
        categoryGroups.push(journalClauses);
      }
      if (pageCategoryFilterActive) categoryGroups.push(pageCategoryClauses);
      const categoryAccountGroups = [];
      for (const clauses of categoryGroups) {
        const matchingAccountIds = await resolveJournalAccountIds(clauses);
        categoryAccountGroups.push(matchingAccountIds.map(String));
        journalConditions.push(matchingAccountIds.length
          ? { "lines.accountId": { $in: matchingAccountIds } }
          : { _id: { $in: [] } });
      }

      let displayAccountIds = null;
      if (account) displayAccountIds = new Set([String(account)]);
      else if (accountFilterActive) displayAccountIds = new Set(accountIds.map(String));
      else if (categoryAccountGroups.length) displayAccountIds = new Set(categoryAccountGroups[0]);

      const numericSearch = /^-?\d+(?:\.\d+)?$/.test(searchText) ? Number(searchText) : null;
      if (searchText && numericSearch === null) {
        const pattern = new RegExp(escapeRegExp(searchText), "i");
        const [matchingAccounts, matchingCategories] = await Promise.all([
          CoaAccount.find({ $or: [{ accountName: pattern }, { accountCode: pattern }] }).select("_id").lean(),
          resolveCategoryClauses({ categoryName: searchText, partialName: true }),
        ]);
        const matchingCategoryAccountIds = await resolveJournalAccountIds(matchingCategories);
        const matchingAccountIds = [...new Set([
          ...matchingAccounts.map((row) => String(row._id)),
          ...matchingCategoryAccountIds.map(String),
        ])];
        const clauses = [{ description: pattern }, { notes: pattern }, { "lines.description": pattern }];
        if (matchingAccountIds.length) clauses.push({ "lines.accountId": { $in: matchingAccountIds } });
        journalConditions.push({ $or: clauses });
      }
      const journalMongoFilter = journalConditions.length ? { $and: journalConditions } : {};
      if (excludeLinkedWithdrawalJournals && !searchText && !description) {
        journalMongoFilter.$and = [
          ...(journalMongoFilter.$and || []),
          { $or: [{ savingsWithdrawalId: { $exists: false } }, { savingsWithdrawalId: null }] },
        ];
      }
      const journalEntries = await JournalEntry.find(journalMongoFilter)
        .populate({
          path: "lines.accountId",
          select: "accountName accountCode currency submenuId",
          populate: {
            path: "submenuId",
            select: "submenuName masterId",
            populate: { path: "masterId", select: "masterName" },
          },
        })
        .sort({ transactionDate: -1, createdAt: -1, _id: -1 })
        .lean();
      const descriptionPattern = description ? new RegExp(escapeRegExp(description), "i") : null;
      const searchPattern = searchText ? new RegExp(escapeRegExp(searchText), "i") : null;
      const minimumAmount = amountMin === null ? null : Number(amountMin);
      const maximumAmount = amountMax === null ? null : Number(amountMax);

      journalRows = journalEntries.flatMap((entry) => {
        const isLinkedWithdrawalEntry = excludeLinkedWithdrawalJournals && Boolean(entry.savingsWithdrawalId);
        if (isLinkedWithdrawalEntry && !searchText && !description) return [];

        const lines = (entry.lines || []).map((line) => ({
          ...line,
          accountName: line.accountId?.accountName || "",
        }));
        const amount = lines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
        if (descriptionPattern && !descriptionPattern.test(entry.description || "")) return [];
        if (searchPattern) {
          const searchableText = [entry.description, entry.notes, ...lines.flatMap((line) => [
            line.description,
            line.accountName,
            line.accountId?.accountCode,
            line.accountId?.submenuId?.submenuName,
            line.accountId?.submenuId?.masterId?.masterName,
          ])]
            .filter(Boolean)
            .join(" ");
          const textMatches = searchPattern.test(searchableText);
          const amountMatches = numericSearch !== null && (
            Math.abs(amount - numericSearch) < 0.01
            || lines.some((line) => Math.abs(Number(line.debit || line.credit || 0) - numericSearch) < 0.01)
          );
          if (!textMatches && !amountMatches) return [];
        }

        const id = String(entry._id);
        const matchingLines = displayAccountIds
          ? lines.filter((line) => displayAccountIds.has(String(line.accountId?._id || line.accountId)))
          : lines;
        if (isLinkedWithdrawalEntry && displayAccountIds && matchingLines.length === 0) return [];
        if (isLinkedWithdrawalEntry && lines.length === 0) return [];
        const displayLines = isLinkedWithdrawalEntry && !displayAccountIds
          ? buildPairedWithdrawalJournalLines(lines)
          : matchingLines;
        const visibleLines = displayLines.length > 0 || displayAccountIds ? displayLines : [null];
        return visibleLines.flatMap((line, displayIndex) => {
          const debit = Number(line?.debit) || 0;
          const credit = Number(line?.credit) || 0;
          const masterName = line?.accountId?.submenuId?.masterId?.masterName || "Assets";
          const signedAmount = line ? normalBalanceMovement(masterName, debit, credit) : amount;
          const lineAmount = line ? Math.abs(signedAmount) : amount;
          if (minimumAmount !== null && Number.isFinite(minimumAmount) && lineAmount < minimumAmount) return [];
          if (maximumAmount !== null && Number.isFinite(maximumAmount) && lineAmount > maximumAmount) return [];
          const lineId = line ? String(line._id) : "";
          const pairSuffix = line?._displayPairIndex === undefined ? "" : `:pair:${line._displayPairIndex}`;
          const displaySide = line
            ? (line._displaySide || (debit > 0 ? "Debit" : "Credit"))
            : "";
          return [{
            _id: line ? `journal:${id}:${lineId}${pairSuffix}` : `journal:${id}`,
            journalEntryId: id,
            journalLineId: lineId || null,
            savingsWithdrawalId: entry.savingsWithdrawalId ? String(entry.savingsWithdrawalId) : null,
            entryType: "journal_entry",
            transactionType: line ? (signedAmount >= 0 ? "Deposit" : "Withdrawal") : "Journal Entry",
            transactionDate: entry.transactionDate,
            createdAt: entry.createdAt,
            description: line
              ? (isLinkedWithdrawalEntry ? (entry.description || "") : [entry.description, line.description].filter(Boolean).join(" · "))
              : entry.description,
            journalLineDisplayLabel: isLinkedWithdrawalEntry && line
              ? [displaySide, line.description].filter(Boolean).join(" · ")
              : "",
            journalDisplayOrder: line?._displayOrder ?? displayIndex,
            displayPairedJournal: isLinkedWithdrawalEntry,
            notes: entry.notes || "",
            amount: line ? lineAmount : amount,
            accountId: line?.accountId || { accountName: "Multiple accounts", currency: "Rp" },
            categoryName: "Journal Entry",
            journalLines: lines,
            runningBalance: null,
            runningBalanceByAccount: [],
            reviewed: null,
          }];
        });
      });

      const entryIds = journalRows.map((row) => row.journalEntryId);
      const matchedJournalItems = entryIds.length
        ? await BankReconciliationItem.find({ journalEntryId: { $in: entryIds }, isMatched: true })
            .select("journalEntryId journalLineId")
            .lean()
        : [];
      const reconciledJournalLines = new Set(matchedJournalItems.map((item) => `${item.journalEntryId}:${item.journalLineId || ""}`));
      journalRows = journalRows.map((row) => ({
        ...row,
        isReconciled: row.journalLineId
          ? reconciledJournalLines.has(`${row.journalEntryId}:${row.journalLineId}`)
          : matchedJournalItems.some((item) => String(item.journalEntryId) === row.journalEntryId),
      }));
    }

    const activeReconciliation = account
      ? await BankReconciliation.findOne({ accountId: account, status: "in_progress" }).select("_id").lean()
      : null;
    const activeReconciliationItems = activeReconciliation
      ? await BankReconciliationItem.find({ reconciliationId: activeReconciliation._id, isMatched: true })
          .select("transactionId journalEntryId journalLineId")
          .lean()
      : [];
    const activeTransactions = new Set(activeReconciliationItems.filter((item) => item.transactionId).map((item) => String(item.transactionId)));
    const activeJournalLines = new Set(activeReconciliationItems
      .filter((item) => item.journalEntryId && item.journalLineId)
      .map((item) => `${item.journalEntryId}:${item.journalLineId}`));
    const rowsWithMatchStatus = [
      ...enriched.map((row) => ({ ...row, isMatched: activeTransactions.has(String(row._id)) })),
      ...journalRows.map((row) => ({
        ...row,
        isMatched: Boolean(row.journalLineId && activeJournalLines.has(`${row.journalEntryId}:${row.journalLineId}`)),
      })),
    ];

    const totalItems = totalTransactionItems + journalRows.length;
    const combinedRows = rowsWithMatchStatus.sort((left, right) => compareRowsBySort(left, right, sort));
    let data = isAll
      ? combinedRows
      : combinedRows.slice((page - 1) * limit, page * limit);

    const pageJournalRows = data.filter((row) => row.entryType === "journal_entry" && (
      !row.displayPairedJournal || isBankAccount(row.accountId)
    ));
    const journalRunningBalanceMap = await calculateJournalEntryRunningBalances(pageJournalRows);
    if (pageJournalRows.length) {
      data = data.map((row) => {
        if (row.entryType !== "journal_entry") return row;
        if (row.displayPairedJournal) {
          if (!isBankAccount(row.accountId)) {
            return { ...row, runningBalance: null, runningBalanceByAccount: [] };
          }

          const accountId = String(row.accountId?._id || row.accountId || "");
          const balance = journalRunningBalanceMap.get(`journal:${row.journalEntryId}:${accountId}`) ?? null;
          return {
            ...row,
            runningBalance: balance,
            runningBalanceByAccount: [{
              accountId,
              accountName: row.accountId?.accountName || "Bank account",
              accountCode: row.accountId?.accountCode || "",
              currency: row.accountId?.currency || "Rp",
              balance,
            }],
          };
        }
        const visibleLines = (row.journalLines || []).filter((line) => (
          !row.journalLineId || String(line._id) === String(row.journalLineId)
        ));
        const runningBalanceByAccount = [...new Map(visibleLines.map((line) => {
          const accountId = String(line.accountId?._id || line.accountId || "");
          return [accountId, {
            accountId,
            accountName: line.accountId?.accountName || "COA",
            accountCode: line.accountId?.accountCode || "",
            currency: line.accountId?.currency || "Rp",
            balance: journalRunningBalanceMap.get(`journal:${row.journalEntryId}:${accountId}`) ?? null,
          }];
        })).values()];
        const accountId = String(row.accountId?._id || row.accountId || "");
        const runningBalance = row.journalLineId
          ? journalRunningBalanceMap.get(`journal:${row.journalEntryId}:${accountId}`) ?? null
          : runningBalanceByAccount.length === 1
            ? runningBalanceByAccount[0].balance
            : null;
        return { ...row, runningBalance, runningBalanceByAccount };
      });
    }

    res.status(200).json({
      success: true,
      data,
      pagination: {
        currentPage: isAll ? 1 : page,
        totalPages: isAll ? 1 : Math.max(Math.ceil(totalItems / limit), 1),
        totalItems,
        itemsPerPage: isAll ? totalItems : limit,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get transaction detail (with splits)
 */
export const getTransaction = async (req, res) => {
  try {
    const txn = await AccountingTransaction.findById(req.params.id)
      .populate("accountId", "accountName accountCode currency")
      .populate("salesTaxId", "taxName abbreviation taxRate")
      .populate("customerId", "name uuid email");

    if (!txn) {
      return res.status(404).json({ success: false, message: "Transaction not found" });
    }

    const obj = txn.toObject();
    obj.categoryName = await resolveCategoryName(obj.categoryId, obj.categoryType);

    let splits = [];
    if (obj.isSplit) {
      const rawSplits = await TransactionSplit.find({ transactionId: obj._id });
      for (const sp of rawSplits) {
        const spObj = sp.toObject();
        spObj.categoryName = await resolveCategoryName(spObj.categoryId, spObj.categoryType);
        splits.push(spObj);
      }
    }

    res.status(200).json({ success: true, data: obj, splits });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Create transaction
 */
export const createTransaction = async (req, res) => {
  try {
    const body = req.body || {};
    const transactionDate = body.transactionDate ?? body.transaction_date;
    const description = body.description ?? "";
    const accountId = body.accountId ?? body.account_id;
    const transactionType = normalizeTransactionType(body.transactionType ?? body.transaction_type ?? body.type);
    const amountRaw = body.amount;
    const categoryId = normalizeNullable(body.categoryId ?? body.category_id);
    const categoryType = normalizeNullable(body.categoryType ?? body.category_type);
    const includeSalesTax = normalizeBooleanish(body.includeSalesTax ?? body.include_sales_tax, false);
    const salesTaxId = normalizeNullable(body.salesTaxId ?? body.sales_tax_id);
    const customerId = normalizeNullable(body.customerId ?? body.customer_id);
    const invoiceNumber = normalizeNullable(body.invoiceNumber ?? body.invoice_number);
    const vendorId = normalizeNullable(body.vendorId ?? body.vendor_id);
    const notes = body.notes ?? "";
    const senderName = body.senderName ?? body.sender_name ?? "";
    const splitRows = normalizeSplitRows(body.splits ?? body.split_data);

    const parsedAmount = Math.abs(parseFloat(amountRaw));

    if (!transactionDate || !accountId || !transactionType || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ success: false, message: "Field wajib tidak lengkap" });
    }
    if (!["Deposit", "Withdrawal"].includes(transactionType)) {
      return res.status(400).json({ success: false, message: "Tipe transaksi tidak valid" });
    }

    let linkedCustomerId = customerId;
    const normalizedInvoiceNumber = invoiceNumber ? String(invoiceNumber).trim().toUpperCase() : null;
    if (normalizedInvoiceNumber) {
      const invoice = await Invoice.findOne({ invoiceNumber: normalizedInvoiceNumber })
        .select("invoiceNumber memberId")
        .lean();
      if (!invoice) {
        return res.status(404).json({ success: false, message: "Invoice tidak ditemukan" });
      }
      if (customerId && String(customerId) !== String(invoice.memberId)) {
        return res.status(400).json({ success: false, message: "Customer harus sesuai dengan pemilik invoice" });
      }
      linkedCustomerId = invoice.memberId;
    }

    const hasSplits = splitRows.length > 0;

    const txnData = {
      transactionDate,
      description,
      accountId,
      transactionType,
      amount: parsedAmount,
      categoryId: hasSplits ? null : categoryId,
      categoryType: hasSplits ? null : categoryType,
      includeSalesTax,
      salesTaxId,
      customerId: linkedCustomerId,
      invoiceNumber: normalizedInvoiceNumber,
      vendorId,
      notes,
      senderName,
      isSplit: hasSplits,
    };

    const uploadedReceipt = getUploadedReceiptFile(req);
    if (uploadedReceipt) {
      txnData.receiptFile = uploadedReceipt.filename;
    }

    const txn = await AccountingTransaction.create(txnData);

    if (hasSplits) {
      const splitDocs = splitRows.map((s) => ({
        transactionId: txn._id,
        amount: s.amount,
        categoryId: s.categoryId,
        categoryType: s.categoryType,
        description: s.description,
      }));
      await TransactionSplit.insertMany(splitDocs);
    }

    await updateAccountBalance(accountId, txnData.amount, transactionType);

    res.status(201).json({
      success: true,
      message: "Transaction created successfully",
      data: txn,
      hasSplits,
      splitCount: hasSplits ? splitRows.length : 0,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Update transaction
 */
export const updateTransaction = async (req, res) => {
  try {
    const txn = await AccountingTransaction.findById(req.params.id);
    if (!txn) {
      return res.status(404).json({ success: false, message: "Transaction not found" });
    }

    const body = req.body || {};
    const transactionDate = body.transactionDate ?? body.transaction_date;
    const description = body.description;
    const accountId = body.accountId ?? body.account_id;
    const transactionType = normalizeTransactionType(body.transactionType ?? body.transaction_type ?? body.type);
    const amountRaw = body.amount;
    const categoryId = normalizeNullable(body.categoryId ?? body.category_id);
    const categoryType = normalizeNullable(body.categoryType ?? body.category_type);
    const includeSalesTaxRaw = body.includeSalesTax ?? body.include_sales_tax;
    const salesTaxId = normalizeNullable(body.salesTaxId ?? body.sales_tax_id);
    const customerIdProvided = Object.prototype.hasOwnProperty.call(body, "customerId")
      || Object.prototype.hasOwnProperty.call(body, "customer_id");
    const invoiceNumberProvided = Object.prototype.hasOwnProperty.call(body, "invoiceNumber")
      || Object.prototype.hasOwnProperty.call(body, "invoice_number");
    const customerId = customerIdProvided
      ? normalizeNullable(body.customerId ?? body.customer_id)
      : txn.customerId;
    const requestedInvoiceNumber = invoiceNumberProvided
      ? normalizeNullable(body.invoiceNumber ?? body.invoice_number)
      : txn.invoiceNumber;
    const normalizedInvoiceNumber = requestedInvoiceNumber
      ? String(requestedInvoiceNumber).trim().toUpperCase()
      : null;
    const vendorId = normalizeNullable(body.vendorId ?? body.vendor_id);
    const notes = body.notes;
    const senderName = body.senderName ?? body.sender_name;
    const splitRows = normalizeSplitRows(body.splits ?? body.split_data);

    const nextTransactionType = transactionType || txn.transactionType;
    const parsedAmount = amountRaw !== undefined && amountRaw !== null ? Math.abs(parseFloat(amountRaw)) : txn.amount;

    if (!["Deposit", "Withdrawal"].includes(nextTransactionType)) {
      return res.status(400).json({ success: false, message: "Tipe transaksi tidak valid" });
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ success: false, message: "Jumlah transaksi tidak valid" });
    }

    let linkedCustomerId = customerId;
    const invoiceLinkChanged = normalizedInvoiceNumber !== (txn.invoiceNumber || null)
      || (customerIdProvided && String(customerId || "") !== String(txn.customerId || ""));
    if (txn.invoicePaymentId && invoiceLinkChanged) {
      return res.status(409).json({
        success: false,
        message: "Customer dan invoice pada transaksi pembayaran invoice tidak dapat diubah di sini",
      });
    }
    if (normalizedInvoiceNumber && invoiceLinkChanged) {
      const invoice = await Invoice.findOne({ invoiceNumber: normalizedInvoiceNumber })
        .select("invoiceNumber memberId")
        .lean();
      if (!invoice) {
        return res.status(404).json({ success: false, message: "Invoice tidak ditemukan" });
      }
      if (customerIdProvided && customerId && String(customerId) !== String(invoice.memberId)) {
        return res.status(400).json({ success: false, message: "Customer harus sesuai dengan pemilik invoice" });
      }
      linkedCustomerId = invoice.memberId;
    }

    const hasSplits = splitRows.length > 0;

    await updateAccountBalance(txn.accountId, txn.amount, txn.transactionType, true);

    txn.transactionDate = transactionDate || txn.transactionDate;
    txn.description = description !== undefined ? description : txn.description;
    txn.accountId = accountId || txn.accountId;
    txn.transactionType = nextTransactionType;
    txn.amount = parsedAmount;
    txn.categoryId = hasSplits ? null : categoryId;
    txn.categoryType = hasSplits ? null : categoryType;
    txn.includeSalesTax = includeSalesTaxRaw !== undefined
      ? normalizeBooleanish(includeSalesTaxRaw, txn.includeSalesTax)
      : txn.includeSalesTax;
    txn.salesTaxId = salesTaxId;
    txn.customerId = linkedCustomerId;
    txn.invoiceNumber = normalizedInvoiceNumber;
    txn.vendorId = vendorId;
    txn.notes = notes !== undefined ? notes : txn.notes;
    txn.senderName = senderName !== undefined ? senderName : txn.senderName;
    txn.isSplit = hasSplits;

    const uploadedReceipt = getUploadedReceiptFile(req);
    if (uploadedReceipt) {
      removeReceiptFile(txn.receiptFile);
      txn.receiptFile = uploadedReceipt.filename;
    }

    await txn.save();

    await TransactionSplit.deleteMany({ transactionId: txn._id });
    if (hasSplits) {
      const splitDocs = splitRows.map((s) => ({
        transactionId: txn._id,
        amount: s.amount,
        categoryId: s.categoryId,
        categoryType: s.categoryType,
        description: s.description,
      }));
      await TransactionSplit.insertMany(splitDocs);
    }

    await updateAccountBalance(txn.accountId, parsedAmount, txn.transactionType);

    res.status(200).json({ success: true, message: "Transaction updated successfully" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Delete transaction
 */
export const deleteTransaction = async (req, res) => {
  try {
    const txn = await AccountingTransaction.findById(req.params.id);
    if (!txn) {
      return res.status(404).json({ success: false, message: "Transaction not found" });
    }

    const affectedItems = await BankReconciliationItem.find({ transactionId: txn._id });
    const affectedReconIds = [...new Set(affectedItems.map((i) => i.reconciliationId.toString()))];
    await BankReconciliationItem.deleteMany({ transactionId: txn._id });

    await updateAccountBalance(txn.accountId, txn.amount, txn.transactionType, true);

    removeReceiptFile(txn.receiptFile);

    await TransactionSplit.deleteMany({ transactionId: txn._id });
    await AccountingTransaction.findByIdAndDelete(txn._id);

    for (const rid of affectedReconIds) {
      try {
        const recon = await BankReconciliation.findById(rid);
        if (recon && recon.status === "in_progress") {
          const matchedBalance = await calculateMatchedBalance(rid);
          const totalMatched = matchedBalance + (recon.startingBalance || 0);
          recon.matchedBalance = totalMatched;
          recon.difference = (recon.closingBalance || 0) - totalMatched;
          await recon.save();
        }
      } catch {
        // ignore per reconciliation failure
      }
    }

    res.status(200).json({ success: true, message: "Transaction deleted successfully" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Toggle reviewed status
 */
export const toggleReviewed = async (req, res) => {
  try {
    const txn = await AccountingTransaction.findById(req.params.id);
    if (!txn) {
      return res.status(404).json({ success: false, message: "Transaction not found" });
    }

    txn.reviewed = !txn.reviewed;
    await txn.save();

    res.status(200).json({ success: true, message: "Review status updated" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * CSV bulk upload
 */
export const uploadTransactions = async (req, res) => {
  try {
    const { accountId, transactions: rows } = req.body;

    if (!accountId || !Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ success: false, message: "Account ID dan data transaksi wajib diisi" });
    }

    const account = await CoaAccount.findById(accountId);
    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    let imported = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNum = i + 1;

      if (!row.date || row.amount === undefined || row.amount === null || row.amount === "") {
        errors.push(`Line ${lineNum}: Missing date or amount`);
        continue;
      }

      const date = new Date(row.date);
      if (isNaN(date.getTime())) {
        errors.push(`Line ${lineNum}: Invalid date format`);
        continue;
      }

      const rawAmount = parseFloat(row.amount);
      if (!Number.isFinite(rawAmount) || rawAmount === 0) {
        errors.push(`Line ${lineNum}: Invalid amount`);
        continue;
      }

      const amount = Math.abs(rawAmount);
      const providedType = normalizeTransactionType(row.type);
      const type = ["Deposit", "Withdrawal"].includes(providedType)
        ? providedType
        : rawAmount >= 0
          ? "Deposit"
          : "Withdrawal";

      await AccountingTransaction.create({
        transactionDate: date,
        description: row.description || "",
        accountId,
        transactionType: type,
        amount,
      });

      await updateAccountBalance(accountId, amount, type);
      imported++;
    }

    res.status(200).json({
      success: true,
      message: `${imported} transactions imported successfully`,
      imported,
      errors,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get account currency
 */
export const getAccountCurrency = async (req, res) => {
  try {
    const account = await CoaAccount.findById(req.params.id);
    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    res.status(200).json({
      success: true,
      currency: account.currency || "Rp",
      accountName: account.accountName,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Helper: calculate matched balance for reconciliation
 */
async function calculateMatchedBalance(reconciliationId) {
  const items = await BankReconciliationItem.find({ reconciliationId, isMatched: true });
  let deposits = 0;
  let withdrawals = 0;

  for (const item of items) {
    const txn = await AccountingTransaction.findById(item.transactionId);
    if (txn) {
      if (txn.transactionType === "Deposit") deposits += Math.abs(txn.amount);
      else withdrawals += Math.abs(txn.amount);
    }
  }

  return deposits - withdrawals;
}
