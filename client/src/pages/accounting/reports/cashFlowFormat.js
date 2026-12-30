export function formatCashFlowMoney(value) {
  const amount = Number(value || 0);
  return `${amount < 0 ? "-" : ""}Rp ${Math.abs(amount).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
