import test from "node:test";
import assert from "node:assert/strict";
import { createRecordLegacySavingsWithdrawal } from "../src/modules/savings-withdrawal/application/recordLegacyWithdrawal.js";

function makeHarness() {
  const state = { request: null, expense: null, journal: null, memberClosed: false };
  const service = createRecordLegacySavingsWithdrawal({
    memberRepository: {
      findForWithdrawalById: async () => ({
        _id: "member-1",
        uuid: "JPSB24159",
        name: "Adhetya",
        bankName: "BCA",
        accountNumber: "1234567890",
        accountHolderName: "Adhetya",
        productId: { _id: "product-1", title: "Kouhai", termDuration: 36, depositAmount: 1_000_000 },
      }),
      markWithdrawalPaid: async () => { state.memberClosed = true; },
    },
    savingsRepository: { findForMember: async () => [] },
    withdrawalRepository: {
      findAnyByMember: async () => null,
      create: async (data) => (state.request = { _id: "withdrawal-1", ...data }),
      save: async (request) => request,
      deleteById: async () => {},
    },
    expenseRepository: {
      assertSourceCashBankAccount: async () => true,
      assertAccountsExist: async () => true,
      create: async (data) => (state.expense = { _id: "expense-1", ...data }),
      createPaymentProof: async () => {},
      deleteById: async () => {},
      deleteLines: async () => {},
      deletePaymentProofs: async () => {},
    },
    accountingGateway: {
      createSavingsWithdrawalJournalEntry: async ({ input }) => {
        state.journal = input;
        return { _id: "journal-1" };
      },
      deleteSavingsWithdrawalJournalEntry: async () => {},
    },
    clock: () => new Date("2026-12-10T00:00:00.000Z"),
    random: () => 0.123456,
  });
  return { state, service };
}

const proofFile = { filename: "transfer-proof.pdf" };
const journalLinesWithDeduction = [
  { accountId: "savings-account", description: "Pencairan bruto", debit: 25_000_000, credit: 0 },
  { accountId: "bank-account", description: "Transfer dan biaya bank", debit: 0, credit: 18_500_000 },
  { accountId: "penalty-account", description: "Penalti", debit: 0, credit: 1_500_000 },
  { accountId: "loan-receivable-account", description: "Pelunasan dana talangan", debit: 0, credit: 5_000_000 },
];

const validInput = {
  transferDate: "2026-12-10",
  accountId: "bank-account",
  paidBy: "Finance SAMIT",
  grossAmount: 25_000_000,
  penaltyAmount: 1_500_000,
  bankFeeAmount: 6_500,
  otherDeductionAmount: 5_000_000,
  otherDeductionNote: "Pelunasan tagihan dana talangan",
  reason: "Pencatatan penutupan tabungan lama.",
  journalLines: journalLinesWithDeduction,
};

test("legacy savings closure stores the student-visible deduction and nets it from transfer", async () => {
  const { state, service } = makeHarness();

  const result = await service.execute({
    memberId: "member-1",
    input: validInput,
    proofFile,
    actor: { id: "finance-1", name: "Finance" },
  });

  assert.equal(result.request.otherDeductionAmount, 5_000_000);
  assert.equal(result.request.otherDeductionNote, "Pelunasan tagihan dana talangan");
  assert.equal(result.request.netAmount, 18_493_500);
  assert.equal(result.expense.amount, 18_493_500);
  assert.match(result.expense.description, /Pelunasan tagihan dana talangan/);
  assert.equal(state.journal.lines.find((line) => line.accountId === "bank-account").credit, 18_500_000);
  assert.equal(state.journal.lines.find((line) => line.accountId === "loan-receivable-account").credit, 5_000_000);
  assert.match(state.journal.notes, /Potongan lainnya: Rp 5000000/);
  assert.match(state.journal.notes, /Pelunasan tagihan dana talangan/);
  assert.equal(state.memberClosed, true);
});

test("legacy savings closure rejects an unexplained other deduction", async () => {
  const { state, service } = makeHarness();

  await assert.rejects(
    service.execute({
      memberId: "member-1",
      input: {
        ...validInput,
        otherDeductionNote: "",
        journalLines: [
          journalLinesWithDeduction[0],
          { ...journalLinesWithDeduction[1], credit: 23_500_000 },
          journalLinesWithDeduction[2],
        ],
      },
      proofFile,
    }),
    (error) => error.code === "OTHER_DEDUCTION_NOTE_REQUIRED",
  );

  assert.equal(state.expense, null);
  assert.equal(state.memberClosed, false);
});
