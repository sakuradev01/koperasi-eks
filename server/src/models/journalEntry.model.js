import mongoose from "mongoose";

const journalEntryLineSchema = new mongoose.Schema({
  accountId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "CoaAccount",
    required: true,
  },
  description: { type: String, trim: true, default: "", maxlength: 255 },
  debit: { type: Number, min: 0, default: 0 },
  credit: { type: Number, min: 0, default: 0 },
});

const journalEntrySchema = new mongoose.Schema({
  savingsWithdrawalId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "SavingsWithdrawal",
    default: undefined,
  },
  transactionDate: {
    type: Date,
    required: [true, "Tanggal jurnal wajib diisi"],
  },
  description: {
    type: String,
    trim: true,
    required: [true, "Deskripsi jurnal wajib diisi"],
    maxlength: 500,
  },
  notes: { type: String, trim: true, default: "" },
  lines: {
    type: [journalEntryLineSchema],
    validate: {
      validator: (lines) => Array.isArray(lines) && lines.length >= 2,
      message: "Jurnal harus memiliki minimal dua baris",
    },
  },
}, { timestamps: true });

journalEntrySchema.index({ transactionDate: -1, createdAt: -1 });
journalEntrySchema.index({ "lines.accountId": 1, transactionDate: -1 });
journalEntrySchema.index(
  { savingsWithdrawalId: 1 },
  { unique: true, partialFilterExpression: { savingsWithdrawalId: { $type: "objectId" } } },
);

const JournalEntry = mongoose.model("JournalEntry", journalEntrySchema);

export { JournalEntry };
