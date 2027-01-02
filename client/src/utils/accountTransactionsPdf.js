import {
  addAccountingReportTable,
  createAccountingReportPdf,
  saveAccountingReportPdf,
} from "./accountingReportPdf.js";

function formatMoney(value) {
  return `Rp ${Math.abs(Number(value || 0)).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatSignedMoney(value) {
  const amount = Number(value || 0);
  return `${amount < 0 ? "-" : ""}${formatMoney(amount)}`;
}

function formatDate(value) {
  const date = new Date(`${String(value || "").slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return String(value || "");
  return date.toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function safeFilenamePart(value) {
  return String(value || "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function exportAccountTransactionsReportPdf({ payload, accountLabel }) {
  const startDate = payload?.startDate || "";
  const endDate = payload?.endDate || "";
  const dateRange = `${formatDate(startDate)} – ${formatDate(endDate)}`;
  const subtitle = `${dateRange} · Account: ${accountLabel || "All accounts"}`;
  const title = "Account Transactions";
  const doc = createAccountingReportPdf(title, subtitle);
  const body = [];
  const rowStyles = [];

  const appendRow = (values, style = null) => {
    body.push(values);
    rowStyles.push(style);
  };

  for (const account of payload?.reportData || []) {
    const accountName = account.account_name || "Account";

    appendRow(
      [accountName, "", "Starting Balance", "", "", formatSignedMoney(account.starting_balance)],
      { fillColor: [248, 250, 252], fontStyle: "bold" },
    );

    for (const transaction of account.transactions || []) {
      appendRow([
        accountName,
        formatDate(transaction.date),
        transaction.description || `Transaction #${transaction.transaction_id}`,
        Number(transaction.debit || 0) > 0 ? formatMoney(transaction.debit) : "",
        Number(transaction.credit || 0) > 0 ? formatMoney(transaction.credit) : "",
        formatSignedMoney(transaction.balance),
      ]);
    }

    appendRow(
      [
        accountName,
        "",
        "Totals and Ending Balance",
        formatMoney(account.total_debit),
        formatMoney(account.total_credit),
        formatSignedMoney(account.ending_balance),
      ],
      { fillColor: [219, 234, 254], fontStyle: "bold" },
    );

    appendRow(
      [
        accountName,
        "",
        "Balance Change",
        Number(account.balance_change_debit || 0) > 0 ? formatMoney(account.balance_change_debit) : "",
        Number(account.balance_change_credit || 0) > 0 ? formatMoney(account.balance_change_credit) : "",
        "",
      ],
      { fillColor: [248, 250, 252], textColor: [71, 85, 105] },
    );
  }

  addAccountingReportTable(doc, {
    title,
    subtitle,
    head: ["Account", "Date", "Description", "Debit", "Credit", "Balance"],
    body,
    rowStyles,
    columnStyles: {
      0: { cellWidth: 120 },
      1: { cellWidth: 64 },
      2: { cellWidth: 330 },
      3: { halign: "right", cellWidth: 82 },
      4: { halign: "right", cellWidth: 82 },
      5: { halign: "right", cellWidth: 84 },
    },
    fontSize: 8,
  });

  saveAccountingReportPdf(
    doc,
    `Account_Transactions_${safeFilenamePart(startDate)}_${safeFilenamePart(endDate)}.pdf`,
  );
}
