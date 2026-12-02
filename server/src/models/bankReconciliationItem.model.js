import mongoose from "mongoose";

const bankReconciliationItemSchema = new mongoose.Schema(
  {
    reconciliationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BankReconciliation",
      required: [true, "Reconciliation ID wajib diisi"],
    },
    transactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AccountingTransaction",
      default: null,
    },
    journalEntryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "JournalEntry",
      default: null,
    },
    journalLineId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    isMatched: {
      type: Boolean,
      default: false,
    },
    matchedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

bankReconciliationItemSchema.pre("validate", function validateSource(next) {
  const hasTransaction = Boolean(this.transactionId);
  const hasJournalEntry = Boolean(this.journalEntryId && this.journalLineId);
  if (hasTransaction === hasJournalEntry) {
    return next(new Error("Reconciliation item must reference one transaction or one journal line."));
  }
  if (Boolean(this.journalEntryId) !== Boolean(this.journalLineId)) {
    return next(new Error("Journal reconciliation item requires both journal entry and line IDs."));
  }
  return next();
});

bankReconciliationItemSchema.index({ reconciliationId: 1 });
bankReconciliationItemSchema.index({ transactionId: 1 });
bankReconciliationItemSchema.index({ reconciliationId: 1, isMatched: 1 });
bankReconciliationItemSchema.index(
  { reconciliationId: 1, transactionId: 1 },
  { unique: true, partialFilterExpression: { transactionId: { $type: "objectId" } } },
);
bankReconciliationItemSchema.index(
  { reconciliationId: 1, journalEntryId: 1, journalLineId: 1 },
  { unique: true, partialFilterExpression: { journalEntryId: { $type: "objectId" } } },
);

const BankReconciliationItem = mongoose.model(
  "BankReconciliationItem",
  bankReconciliationItemSchema
);

export { BankReconciliationItem };
