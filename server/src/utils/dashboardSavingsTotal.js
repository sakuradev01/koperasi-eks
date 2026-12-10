const toAmount = (value) => {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
};

export function calculateDashboardSavingsTotal({
  approvedDeposits = 0,
  approvedWithdrawals = 0,
  paidWithdrawalGross = 0,
} = {}) {
  return toAmount(approvedDeposits)
    - toAmount(approvedWithdrawals)
    - toAmount(paidWithdrawalGross);
}
