import { BankReconciliation } from "../../models/bankReconciliation.model.js";
import { BankReconciliationItem } from "../../models/bankReconciliationItem.model.js";
import { AccountingTransaction } from "../../models/accountingTransaction.model.js";
import { JournalEntry } from "../../models/journalEntry.model.js";
import { CoaAccount } from "../../models/coaAccount.model.js";
import { recalculateReconciliationBalance } from "../../services/bankReconciliationBalance.service.js";

const idOf = (value) => value == null ? "" : String(value._id || value);

async function serializeReconciliationItems(reconciliation, matchedOnly = false) {
  const query = { reconciliationId: reconciliation._id };
  if (matchedOnly) query.isMatched = true;
  const items = await BankReconciliationItem.find(query).lean();
  const transactionIds = items.map((item) => item.transactionId).filter(Boolean);
  const journalEntryIds = items.map((item) => item.journalEntryId).filter(Boolean);
  const [transactions, entries] = await Promise.all([
    transactionIds.length ? AccountingTransaction.find({ _id: { $in: transactionIds } }).lean() : [],
    journalEntryIds.length
      ? JournalEntry.find({ _id: { $in: journalEntryIds } }).populate("lines.accountId", "accountName accountCode currency").lean()
      : [],
  ]);
  const transactionById = new Map(transactions.map((row) => [idOf(row._id), row]));
  const entryById = new Map(entries.map((row) => [idOf(row._id), row]));
  const orphanIds = [];
  const rows = [];

  for (const item of items) {
    if (item.transactionId) {
      const transaction = transactionById.get(idOf(item.transactionId));
      if (!transaction) { orphanIds.push(item._id); continue; }
      rows.push({
        ...transaction,
        entryType: "transaction",
        sourceType: "transaction",
        sourceId: `transaction:${idOf(transaction._id)}`,
        isMatched: item.isMatched,
        itemId: item._id,
        matchedAt: item.matchedAt,
      });
      continue;
    }

    const entry = entryById.get(idOf(item.journalEntryId));
    const line = entry?.lines?.find((candidate) => idOf(candidate._id) === idOf(item.journalLineId));
    if (!entry || !line) { orphanIds.push(item._id); continue; }
    const isDebit = Number(line.debit || 0) > 0;
    const account = line.accountId && typeof line.accountId === "object" ? line.accountId : null;
    rows.push({
      _id: `journal:${idOf(entry._id)}:${idOf(line._id)}`,
      entryType: "journal_entry",
      sourceType: "journal_entry",
      sourceId: `journal:${idOf(entry._id)}:${idOf(line._id)}`,
      journalEntryId: entry._id,
      journalLineId: line._id,
      transactionDate: entry.transactionDate,
      description: [entry.description, line.description].filter(Boolean).join(" · "),
      lineDescription: line.description || "",
      transactionType: isDebit ? "Deposit" : "Withdrawal",
      amount: isDebit ? Number(line.debit) : Number(line.credit),
      accountId: account?._id || line.accountId,
      accountName: account?.accountName || "",
      notes: entry.notes || "",
      isMatched: item.isMatched,
      itemId: item._id,
      matchedAt: item.matchedAt,
    });
  }

  if (orphanIds.length) await BankReconciliationItem.deleteMany({ _id: { $in: orphanIds } });
  rows.sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate));
  return rows;
}

export const getReconciliation = async (req, res) => {
  try {
    const { accountId } = req.query;
    let selectedAccount = null;
    let history = [];
    let activeReconciliation = null;
    let lastCompleted = null;
    let startingBalance = 0;
    if (accountId) {
      selectedAccount = await CoaAccount.findById(accountId);
      history = await BankReconciliation.find({ accountId, status: "completed" }).sort({ statementEndDate: -1 });
      activeReconciliation = await BankReconciliation.findOne({ accountId, status: "in_progress" });
      lastCompleted = await BankReconciliation.findOne({ accountId, status: "completed" }).sort({ statementEndDate: -1 });
      startingBalance = lastCompleted ? lastCompleted.closingBalance : 0;
    }
    res.status(200).json({ success: true, selectedAccount, history, activeReconciliation, lastCompleted, startingBalance });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const startReconciliation = async (req, res) => {
  try {
    const { accountId, statementEndDate, closingBalance } = req.body;
    if (!accountId || !statementEndDate || closingBalance === undefined) {
      return res.status(400).json({ success: false, message: "All fields are required" });
    }
    if (await BankReconciliation.findOne({ accountId, status: "in_progress" })) {
      return res.status(400).json({ success: false, message: "There is already an active reconciliation for this account" });
    }

    const lastCompleted = await BankReconciliation.findOne({ accountId, status: "completed" }).sort({ statementEndDate: -1 });
    const startingBalance = lastCompleted ? lastCompleted.closingBalance : 0;
    const closing = Number(closingBalance);
    if (!Number.isFinite(closing)) return res.status(400).json({ success: false, message: "Closing balance must be a valid number" });
    const recon = await BankReconciliation.create({
      accountId,
      statementEndDate,
      startingBalance,
      closingBalance: closing,
      matchedBalance: startingBalance,
      difference: closing - startingBalance,
      status: "in_progress",
    });

    const [allTransactions, completedRecons, entries] = await Promise.all([
      AccountingTransaction.find({ accountId, transactionDate: { $lte: new Date(statementEndDate) } }).select("_id").lean(),
      BankReconciliation.find({ accountId, status: "completed" }).select("_id").lean(),
      JournalEntry.find({ transactionDate: { $lte: new Date(statementEndDate) }, "lines.accountId": accountId })
        .select("_id lines._id lines.accountId")
        .lean(),
    ]);
    const completedIds = completedRecons.map((row) => row._id);
    const completedItems = completedIds.length
      ? await BankReconciliationItem.find({ reconciliationId: { $in: completedIds }, isMatched: true }).lean()
      : [];
    const reconciledTransactions = new Set(completedItems.filter((item) => item.transactionId).map((item) => idOf(item.transactionId)));
    const reconciledJournalLines = new Set(completedItems
      .filter((item) => item.journalEntryId && item.journalLineId)
      .map((item) => `${idOf(item.journalEntryId)}:${idOf(item.journalLineId)}`));
    const itemDocs = allTransactions
      .filter((transaction) => !reconciledTransactions.has(idOf(transaction._id)))
      .map((transaction) => ({ reconciliationId: recon._id, transactionId: transaction._id, isMatched: false }));
    for (const entry of entries) {
      for (const line of entry.lines || []) {
        if (idOf(line.accountId) !== idOf(accountId)) continue;
        if (reconciledJournalLines.has(`${idOf(entry._id)}:${idOf(line._id)}`)) continue;
        itemDocs.push({ reconciliationId: recon._id, journalEntryId: entry._id, journalLineId: line._id, isMatched: false });
      }
    }
    if (itemDocs.length) await BankReconciliationItem.insertMany(itemDocs, { ordered: false });
    await recalculateReconciliationBalance(recon._id);
    res.status(201).json({ success: true, message: "Reconciliation started", reconciliationId: recon._id });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const processReconciliation = async (req, res) => {
  try {
    const recon = await BankReconciliation.findById(req.params.id);
    if (!recon) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    const account = await CoaAccount.findById(recon.accountId);
    const transactions = await serializeReconciliationItems(recon);
    const stats = await recalculateReconciliationBalance(recon._id);
    res.status(200).json({ success: true, reconciliation: stats.reconciliation, account, transactions, matchedBalance: stats.matchedBalance, unmatchedCount: stats.unmatchedCount });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const toggleMatch = async (req, res) => {
  try {
    const { reconciliationId, transactionId, journalEntryId, journalLineId } = req.body;
    if (!reconciliationId || (!transactionId && !(journalEntryId && journalLineId))) {
      return res.status(400).json({ success: false, message: "Invalid request" });
    }
    const reconciliation = await BankReconciliation.findById(reconciliationId);
    if (!reconciliation) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    if (reconciliation.status !== "in_progress") {
      return res.status(409).json({ success: false, message: "Completed reconciliations cannot be changed" });
    }
    const sourceFilter = transactionId ? { transactionId } : { journalEntryId, journalLineId };
    const item = await BankReconciliationItem.findOne({ reconciliationId, ...sourceFilter });
    if (!item) return res.status(404).json({ success: false, message: "Item not found" });
    item.isMatched = !item.isMatched;
    item.matchedAt = item.isMatched ? new Date() : null;
    await item.save();
    const stats = await recalculateReconciliationBalance(reconciliationId);
    if (!stats) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    res.status(200).json({ success: true, matchedBalance: stats.matchedBalance, difference: stats.difference, unmatchedCount: stats.unmatchedCount });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const completeReconciliation = async (req, res) => {
  try {
    const stats = await recalculateReconciliationBalance(req.params.id);
    if (!stats) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    const recon = stats.reconciliation;
    if (recon.status !== "in_progress") {
      return res.status(409).json({ success: false, message: "This reconciliation is already completed" });
    }
    if (Math.abs(recon.difference) > 0.01) {
      return res.status(400).json({ success: false, message: "Cannot complete reconciliation. Difference must be 0.00" });
    }
    recon.status = "completed";
    recon.reconciledOn = new Date();
    await recon.save();
    res.status(200).json({ success: true, message: "Reconciliation completed successfully" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const cancelReconciliation = async (req, res) => {
  try {
    const recon = await BankReconciliation.findById(req.params.id);
    if (!recon) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    if (recon.status !== "in_progress") {
      return res.status(409).json({ success: false, message: "Completed reconciliations cannot be cancelled" });
    }
    await BankReconciliationItem.deleteMany({ reconciliationId: recon._id });
    await BankReconciliation.findByIdAndDelete(recon._id);
    res.status(200).json({ success: true, message: "Reconciliation cancelled" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const removeItems = async (req, res) => {
  try {
    const { reconciliationId, itemIds, transactionIds, journalLines } = req.body;
    if (!reconciliationId || !(itemIds?.length || transactionIds?.length || journalLines?.length)) {
      return res.status(400).json({ success: false, message: "Reconciliation and item IDs are required" });
    }
    const recon = await BankReconciliation.findById(reconciliationId);
    if (!recon || recon.status !== "in_progress") {
      return res.status(400).json({ success: false, message: "Only in-progress reconciliations can be modified" });
    }
    const sourceClauses = [];
    if (itemIds?.length) sourceClauses.push({ _id: { $in: itemIds } });
    if (transactionIds?.length) sourceClauses.push({ transactionId: { $in: transactionIds } });
    for (const row of journalLines || []) {
      if (row.journalEntryId && row.journalLineId) sourceClauses.push({ journalEntryId: row.journalEntryId, journalLineId: row.journalLineId });
    }
    await BankReconciliationItem.deleteMany({ reconciliationId, $or: sourceClauses });
    const stats = await recalculateReconciliationBalance(reconciliationId);
    res.status(200).json({ success: true, unmatchedCount: stats.unmatchedCount, matchedBalance: stats.matchedBalance, difference: stats.difference });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateClosingBalance = async (req, res) => {
  try {
    const { reconciliationId, closingBalance } = req.body;
    const value = Number(closingBalance);
    if (!reconciliationId || closingBalance === undefined || !Number.isFinite(value)) {
      return res.status(400).json({ success: false, message: "Invalid request" });
    }
    const recon = await BankReconciliation.findById(reconciliationId);
    if (!recon) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    if (recon.status !== "in_progress") {
      return res.status(409).json({ success: false, message: "Completed reconciliations cannot be changed" });
    }
    recon.closingBalance = value;
    await recon.save();
    const stats = await recalculateReconciliationBalance(recon._id);
    res.status(200).json({ success: true, difference: stats.difference });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const viewReconciliation = async (req, res) => {
  try {
    const recon = await BankReconciliation.findById(req.params.id);
    if (!recon) return res.status(404).json({ success: false, message: "Reconciliation not found" });
    const account = await CoaAccount.findById(recon.accountId);
    const transactions = await serializeReconciliationItems(recon, true);
    res.status(200).json({ success: true, reconciliation: recon, account, transactions });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
