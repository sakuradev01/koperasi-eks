import test from "node:test";
import assert from "node:assert/strict";
import { calculateDashboardSavingsTotal } from "../src/utils/dashboardSavingsTotal.js";

test("deducts the gross balance when a savings closure is paid", () => {
  const total = calculateDashboardSavingsTotal({
    approvedDeposits: 1_593_000_000,
    paidWithdrawalGross: 10_000_000,
  });

  assert.equal(total, 1_583_000_000);
});

test("deducts approved legacy withdrawals as well as paid closures", () => {
  const total = calculateDashboardSavingsTotal({
    approvedDeposits: 1_000,
    approvedWithdrawals: 250,
    paidWithdrawalGross: 400,
  });

  assert.equal(total, 350);
});

test("treats missing or invalid aggregate values as zero", () => {
  assert.equal(calculateDashboardSavingsTotal({ approvedDeposits: "invalid" }), 0);
});
