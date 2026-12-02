import { BankReconciliation } from "../models/bankReconciliation.model.js";
import { BankReconciliationItem } from "../models/bankReconciliationItem.model.js";
import { AccountingTransaction } from "../models/accountingTransaction.model.js";
import { JournalEntry } from "../models/journalEntry.model.js";

function idOf(value) {
  if (value === undefined || value === null) return "";
  return String(value._id || value);
}

export async function recalculateReconciliationBalance(reconciliationId) {
  const reconciliation = await BankReconciliation.findById(reconciliationId);
  if (!reconciliation) return null;

  const items = await BankReconciliationItem.find({
    reconciliationId: reconciliation._id,
    isMatched: true,
  }).lean();
  const transactionIds = items.map((item) => item.transactionId).filter(Boolean);
  const journalEntryIds = items.map((item) => item.journalEntryId).filter(Boolean);

  const [transactions, journalEntries] = await Promise.all([
    transactionIds.length
      ? AccountingTransaction.find({ _id: { $in: transactionIds } })
        .select("_id transactionType amount")
        .lean()
      : [],
    journalEntryIds.length
      ? JournalEntry.find({ _id: { $in: journalEntryIds } })
        .select("_id lines._id lines.debit lines.credit")
        .lean()
      : [],
  ]);

  const transactionById = new Map(transactions.map((row) => [idOf(row._id), row]));
  const entryById = new Map(journalEntries.map((row) => [idOf(row._id), row]));
  let movement = 0;

  for (const item of items) {
    if (item.transactionId) {
      const transaction = transactionById.get(idOf(item.transactionId));
      if (!transaction) continue;
      const amount = Math.abs(Number(transaction.amount) || 0);
      movement += transaction.transactionType === "Deposit" ? amount : -amount;
      continue;
    }

    const entry = entryById.get(idOf(item.journalEntryId));
    const line = entry?.lines?.find((candidate) => idOf(candidate._id) === idOf(item.journalLineId));
    if (line) movement += (Number(line.debit) || 0) - (Number(line.credit) || 0);
  }

  reconciliation.matchedBalance = Number(reconciliation.startingBalance || 0) + movement;
  reconciliation.difference = Number(reconciliation.closingBalance || 0) - reconciliation.matchedBalance;
  await reconciliation.save();

  return {
    reconciliation,
    matchedBalance: reconciliation.matchedBalance,
    difference: reconciliation.difference,
    unmatchedCount: await BankReconciliationItem.countDocuments({
      reconciliationId: reconciliation._id,
      isMatched: false,
    }),
  };
}
