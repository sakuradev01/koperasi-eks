/* eslint-disable react/prop-types */
import { formatCashFlowMoney } from "./cashFlowFormat.js";

function formatDate(value) {
  if (!value) return "";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
}

export function CashFlowOverview({ report, startDate, endDate }) {
  const rows = [
    { label: "Starting Balance", value: report.starting_balance, note: `As of ${formatDate(startDate)}` },
    { label: "Gross Cash Inflow", value: report.gross_cash_inflow, tone: "positive" },
    { label: "Gross Cash Outflow", value: report.gross_cash_outflow, tone: "negative" },
    { label: "Net Cash Change", value: report.net_cash_change, tone: report.net_cash_change < 0 ? "negative" : "positive" },
    { label: "Ending Balance", value: report.ending_balance, note: `As of ${formatDate(endDate)}` },
  ];

  return (
    <section className="cf-overview-card" aria-labelledby="cf-overview-heading">
      <h2 id="cf-overview-heading">Cash Flow Overview</h2>
      <div className="cf-overview-grid">
        {rows.map((row) => (
          <div key={row.label}>
            <span>{row.label}</span>
            <strong className={row.tone || ""}>{formatCashFlowMoney(row.value)}</strong>
            {row.note ? <small>{row.note}</small> : null}
          </div>
        ))}
      </div>
    </section>
  );
}

export function CashAccountBalances({ accounts = [] }) {
  return (
    <section className="cf-cash-accounts" aria-labelledby="cf-cash-accounts-heading">
      <h2 id="cf-cash-accounts-heading">Cash Account Balances</h2>
      <div className="cf-cash-account-header">
        <span>Account</span><span>Starting balance</span><span>Ending balance</span><span>Change</span>
      </div>
      {accounts.map((account) => (
        <div className="cf-cash-account-row" key={account.id}>
          <span>{account.account_code ? <small>{account.account_code}</small> : null}{account.account_name}</span>
          <span>{formatCashFlowMoney(account.starting_balance)}</span>
          <span>{formatCashFlowMoney(account.ending_balance)}</span>
          <span className={account.net_cash_change < 0 ? "negative" : "positive"}>{formatCashFlowMoney(account.net_cash_change)}</span>
        </div>
      ))}
      {!accounts.length ? <div className="cf-empty">No cash or bank accounts are configured in the chart of accounts.</div> : null}
    </section>
  );
}
