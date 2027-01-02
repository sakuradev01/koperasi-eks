import { Fragment, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  getAccountTransactionsReport,
  filterAccountTransactionsReport,
  exportAccountTransactionsCsv,
} from "../../../api/accountingApi";
import { buildAccountTransactionsRowHref } from "../../../utils/accountingReportLinks.js";
import { exportAccountTransactionsReportPdf } from "../../../utils/accountTransactionsPdf.js";
import "./account-transactions.css";

function toDateInputValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatMoney(value) {
  return `Rp ${Math.abs(Number(value || 0)).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatSignedMoney(value) {
  const amount = Number(value || 0);
  const prefix = amount < 0 ? "-" : "";
  return `${prefix}${formatMoney(amount)}`;
}

function getMemberDisclosureKey(account) {
  return JSON.stringify([String(account.account_id), String(account.customer_id || "unassigned")]);
}

function toggleDisclosure(setItems, key) {
  setItems((previous) => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
}

function triggerBlobDownload(response, fallbackName) {
  const contentDisposition = response.headers?.["content-disposition"] || "";
  const match = contentDisposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const blob = new Blob([response.data], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function getAccountOptionLabel(option) {
  return String(option?.name || "")
    .trim()
    .replace(/^└\s*/, "");
}

function findReceivableAccountFilter(options = []) {
  const allReceivables = options.find((option) => option.id === "all_receivables");
  if (allReceivables) return allReceivables.id;

  const receivableSubmenu = options.find((option) => (
    option.type === "submenu"
    && String(option.master_name || "").trim().toLowerCase() === "assets"
    && String(option.submenu_name || option.name || "").replace(/^\s*└\s*/, "").trim().toLowerCase() === "accounts receivable"
  ));
  if (receivableSubmenu) return receivableSubmenu.id;

  const receivableAccount = options.find((option) => (
    option.type === "account" && /receivable|piutang/i.test(option.name)
  ));
  return receivableAccount?.id || "all_receivables";
}

function AccountSearchSelect({
  options,
  value,
  onChange,
  id = "at-account-filter",
  placeholder = "Cari akun COA...",
  emptyLabel = "Akun tidak ditemukan.",
}) {
  const selectedOption = options.find((option) => String(option.id) === String(value))
    || options[0];
  const selectedLabel = getAccountOptionLabel(selectedOption);
  const [query, setQuery] = useState(selectedLabel);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId = `${id}-options`;

  useEffect(() => {
    if (!isOpen) setQuery(selectedLabel);
  }, [isOpen, selectedLabel]);

  const filteredOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("id-ID");
    if (!normalizedQuery || query === selectedLabel) return options;
    return options.filter((option) => getAccountOptionLabel(option).toLocaleLowerCase("id-ID").includes(normalizedQuery));
  }, [options, query, selectedLabel]);

  const selectOption = (option) => {
    onChange(String(option.id));
    setQuery(getAccountOptionLabel(option));
    setIsOpen(false);
    setActiveIndex(0);
  };

  const handleKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((index) => Math.min(index < 0 ? 0 : index + 1, Math.max(filteredOptions.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter" && isOpen && filteredOptions[activeIndex]) {
      event.preventDefault();
      selectOption(filteredOptions[activeIndex]);
    } else if (event.key === "Escape") {
      setIsOpen(false);
      setQuery(selectedLabel);
    }
  };

  return (
    <div className="at-account-search">
      <input
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-activedescendant={isOpen && filteredOptions[activeIndex] ? `${listId}-${activeIndex}` : undefined}
        value={query}
        placeholder={placeholder}
        onFocus={(event) => {
          event.target.select();
          setIsOpen(true);
        }}
        onBlur={() => {
          setIsOpen(false);
          setQuery(selectedLabel);
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveIndex(0);
          setIsOpen(true);
        }}
        onKeyDown={handleKeyDown}
      />
      {isOpen && (
        <ul id={listId} role="listbox" className="at-account-search-options">
          {filteredOptions.length ? filteredOptions.map((option, index) => (
            <li
              id={`${listId}-${index}`}
              key={option.id}
              role="option"
              aria-selected={String(option.id) === String(value)}
              className={index === activeIndex ? "active" : ""}
              title={getAccountOptionLabel(option)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectOption(option)}
            >
              {getAccountOptionLabel(option)}
            </li>
          )) : (
            <li role="option" aria-disabled="true" className="at-account-search-empty">{emptyLabel}</li>
          )}
        </ul>
      )}
    </div>
  );
}

export default function AccountTransactions({ customerMode = false } = {}) {
  const now = new Date();
  const today = toDateInputValue(now);
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [payload, setPayload] = useState(null);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [expandedMembers, setExpandedMembers] = useState(() => new Set());

  const [filters, setFilters] = useState({
    year: String(now.getFullYear()),
    start_date: `${now.getFullYear()}-01-01`,
    end_date: today,
    account_filter: customerMode ? "all_receivables" : "all",
    contact_filter: "all",
    date_preset: "custom",
  });
  const memberOptions = useMemo(
    () => (payload?.contacts || []).filter((contact) => String(contact.id || "").startsWith("customer_")),
    [payload?.contacts],
  );

  useEffect(() => {
    const fetchInitial = async () => {
      setLoading(true);
      setError("");
      try {
        const query = Object.fromEntries(new URLSearchParams(location.search).entries());
        if (!customerMode) {
          delete query.contact_filter;
          delete query.contactFilter;
          delete query.customer_receivable_history;
        } else {
          query.customer_receivable_history = "1";
        }
        const requestedContact = query.contact_filter || query.contactFilter || "all";
        const requestedAccount = query.account_filter || query.accountFilter || "";
        const res = await getAccountTransactionsReport(query);
        if (!res?.success) throw new Error(res?.message || "Failed to load report");
        const accountFilter = customerMode
          ? res.data.accountFilter || findReceivableAccountFilter(res.data.accountsHierarchy || [])
          : requestedAccount || res.data.accountFilter || "all";
        const contactFilter = customerMode ? res.data.contactFilter || requestedContact : "all";
        const reportPayload = {
          ...res.data,
          accountFilter,
          contactFilter: customerMode ? contactFilter : "all",
        };

        setPayload(reportPayload);
        setExpandedGroups(new Set());
        setExpandedMembers(new Set());
        setFilters((prev) => ({
          ...prev,
          year: String(reportPayload.year || prev.year),
          start_date: reportPayload.startDate || prev.start_date,
          end_date: reportPayload.endDate || prev.end_date,
          account_filter: reportPayload.accountFilter || accountFilter,
          contact_filter: customerMode
            ? reportPayload.contactFilter || "all"
            : "all",
          date_preset: reportPayload.datePreset || prev.date_preset,
        }));
      } catch (err) {
        setError(err?.response?.data?.message || err.message || "Failed to load report");
      } finally {
        setLoading(false);
      }
    };

    fetchInitial();
  }, [location.search, customerMode]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      if (customerMode && !String(filters.contact_filter || "").startsWith("customer_")) {
        if (filters.contact_filter !== "all") throw new Error("Pilih anggota yang valid.");
      }
      const requestFilters = customerMode
        ? { ...filters, customer_receivable_history: "1" }
        : { ...filters, contact_filter: "all" };
      const res = await filterAccountTransactionsReport(requestFilters);
      if (!res?.success) throw new Error(res?.message || "Failed to filter report");
      setPayload(res.data);
      setExpandedGroups(new Set());
      setExpandedMembers(new Set());
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to filter report");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      if (customerMode && !String(filters.contact_filter || "").startsWith("customer_")) {
        if (filters.contact_filter !== "all") {
          setError("Pilih anggota yang valid sebelum mengekspor laporan.");
          return;
        }
      }
      const exportFilters = customerMode
        ? { ...filters, customer_receivable_history: "1" }
        : { ...filters, contact_filter: "all" };
      const response = await exportAccountTransactionsCsv(exportFilters);
      const filenamePrefix = customerMode ? "customer_receivable_history" : "account_transactions";
      triggerBlobDownload(response, `${filenamePrefix}_${Date.now()}.csv`);
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to export CSV");
    }
  };

  const handleExportPdf = () => {
    if (!payload?.reportData?.length) return;

    try {
      const accountFilter = payload.accountFilter || "all";
      const selectedAccount = (payload.accountsHierarchy || []).find(
        (option) => String(option.id) === String(accountFilter),
      );
      const accountLabel = accountFilter === "all"
        ? "All accounts"
        : getAccountOptionLabel(selectedAccount) || "Selected account";
      exportAccountTransactionsReportPdf({ payload, accountLabel });
      setError("");
    } catch (err) {
      setError(err.message || "Failed to export PDF");
    }
  };

  const handleYearChange = (year) => {
    setFilters((prev) => ({
      ...prev,
      year,
      start_date: `${year}-01-01`,
      end_date: year === String(now.getFullYear()) ? today : `${year}-12-31`,
      date_preset: "custom",
    }));
  };

  const handleDatePresetChange = (value) => {
    const selectedPreset = (payload?.dateRangePresets || []).find((preset) => preset.value === value);
    if (!selectedPreset) {
      setFilters((prev) => ({ ...prev, date_preset: value }));
      return;
    }

    setFilters((prev) => ({
      ...prev,
      date_preset: value,
      start_date: selectedPreset.start || prev.start_date,
      end_date: selectedPreset.end || prev.end_date,
    }));
  };

  if (loading) {
    return <div className="p-6 text-sm text-gray-500">Loading {customerMode ? "Customer Receivable History" : "Account Transactions"} report...</div>;
  }

  if (!payload) {
    return <div className="p-6 text-sm text-red-600">{error || "Report data is unavailable."}</div>;
  }

  const accountGroups = [];
  if (customerMode) {
    const groups = new Map();
    for (const account of payload.reportData || []) {
      if (!groups.has(account.account_id)) groups.set(account.account_id, {
        account,
        members: [],
        balance: 0,
      });
      const group = groups.get(account.account_id);
      group.members.push(account);
      group.balance += Number(account.ending_balance || 0);
    }
    accountGroups.push(...groups.values());
    for (const group of accountGroups) {
      group.members.sort((a, b) => Number(!a.customer_id) - Number(!b.customer_id)
        || String(a.customer_name).localeCompare(String(b.customer_name)));
    }
  }

  const renderAccount = (account) => {
    const balanceChange = Number(account.ending_balance || 0) - Number(account.starting_balance || 0);
    const creditNormal = account.normal_balance === "credit";
    const debitMovementClass = creditNormal ? "at-negative" : "at-positive";
    const creditMovementClass = creditNormal ? "at-positive" : "at-negative";
    const AccountBlock = customerMode ? "details" : "div";
    const AccountHeader = customerMode ? "summary" : "div";
    const memberKey = getMemberDisclosureKey(account);
    return (
      <AccountBlock className={customerMode ? "at-member-block" : "at-account-block"} open={customerMode ? expandedMembers.has(memberKey) : undefined}>
        <AccountHeader
          className={customerMode ? "at-account-header at-account-summary" : "at-account-header"}
          onClick={customerMode ? (event) => {
            event.preventDefault();
            toggleDisclosure(setExpandedMembers, memberKey);
          } : undefined}
        >
          <div className="at-account-summary-content">
            <h3 className="at-account-name">{customerMode
              ? (account.customer_id ? account.customer_name : (account.transactions.length || account.starting_balance ? "Tanpa anggota tertaut" : "Belum ada transaksi"))
              : account.account_name}</h3>
            {!customerMode && <p className="at-account-path">
              Under: <span>{account.master_name}</span> &gt; <span>{account.submenu_name}</span>
            </p>}
            {!customerMode && <p className="at-normal-balance">
              Normal balance: {account.normal_balance === "credit" ? "Credit" : "Debit"}
            </p>}
          </div>
          {customerMode ? (
            <span className="at-account-summary-side">
              <span>{(account.transactions || []).length} transaksi</span>
              <strong className={Number(account.ending_balance || 0) >= 0 ? "at-positive" : "at-negative"}>
                {formatSignedMoney(account.ending_balance)}
              </strong>
              <span className="at-account-chevron" aria-hidden="true" />
            </span>
          ) : null}
        </AccountHeader>

        <div className="at-table-wrap">
          <table className={`at-table ${customerMode ? "at-table-customer" : ""}`}>
            <colgroup>
              <col className="at-col-date" />
              <col />
              {customerMode ? <col className="at-col-invoice" /> : null}
              <col className="at-col-money" />
              <col className="at-col-money" />
              <col className="at-col-balance" />
            </colgroup>
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                {customerMode ? <th>Invoice</th> : null}
                <th className="num">
                  Debit
                </th>
                <th className="num">
                  Credit
                </th>
                <th className="num">
                  Balance
                </th>
              </tr>
            </thead>
            <tbody>
              <tr className="at-row-starting">
                <td />
                <td>Starting Balance</td>
                {customerMode ? <td /> : null}
                <td className="num" />
                <td className="num" />
                <td
                  className={`num ${
                    Number(account.starting_balance || 0) >= 0 ? "at-positive" : "at-negative"
                  }`}
                >
                  {formatSignedMoney(account.starting_balance)}
                </td>
              </tr>

              {(account.transactions || []).map((txn, txnIndex) => (
                <tr key={`${txn.transaction_id}-${txnIndex}`}>
                  <td>
                    {new Date(txn.date).toLocaleDateString("en-US", {
                      month: "short",
                      day: "2-digit",
                      year: "numeric",
                    })}
                  </td>
                  <td className="at-description-cell">
                    <a
                      className="at-link"
                      href={buildAccountTransactionsRowHref(account, txn.transaction_id)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {txn.description || `Transaction #${txn.transaction_id}`}
                    </a>
                  </td>
                  {customerMode ? <td>{txn.invoice_number || "—"}</td> : null}
                  <td className={`num ${Number(txn.debit || 0) > 0 ? debitMovementClass : ""}`}>
                    {Number(txn.debit || 0) > 0 ? formatMoney(txn.debit) : ""}
                  </td>
                  <td className={`num ${Number(txn.credit || 0) > 0 ? creditMovementClass : ""}`}>
                    {Number(txn.credit || 0) > 0 ? formatMoney(txn.credit) : ""}
                  </td>
                  <td className={`num ${Number(txn.balance || 0) >= 0 ? "at-positive" : "at-negative"}`}>
                    {formatSignedMoney(txn.balance)}
                  </td>
                </tr>
              ))}

            </tbody>
            <tfoot>
              <tr className="at-row-total">
                <td colSpan={customerMode ? 3 : 2}>Totals and Ending Balance</td>
                <td className="num">{formatMoney(account.total_debit)}</td>
                <td className="num">{formatMoney(account.total_credit)}</td>
                <td
                  className={`num ${
                    Number(account.ending_balance || 0) >= 0 ? "at-positive" : "at-negative"
                  }`}
                >
                  {formatSignedMoney(account.ending_balance)}
                </td>
              </tr>
              <tr className="at-row-change">
                <td colSpan={customerMode ? 3 : 2}>Balance Change</td>
                <td className={`num ${Number(account.balance_change_debit || 0) > 0 ? (balanceChange >= 0 ? "at-positive" : "at-negative") : ""}`}>
                  {Number(account.balance_change_debit || 0) > 0 ? formatMoney(account.balance_change_debit) : ""}
                </td>
                <td className={`num ${Number(account.balance_change_credit || 0) > 0 ? (balanceChange >= 0 ? "at-positive" : "at-negative") : ""}`}>
                  {Number(account.balance_change_credit || 0) > 0 ? formatMoney(account.balance_change_credit) : ""}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </AccountBlock>
    );
  };

  return (
    <div className="at-content">
      <div className="at-header">
        <div>
          <h1 className="at-title">{customerMode ? "Customer Receivable History" : "Account Transactions"}</h1>
          <p className="at-subtitle">
            {customerMode ? "Accounts Receivable · pilih nama anggota di bawah sub-COA untuk melihat riwayat pembayaran" : "General Ledger Report · all contacts"}
          </p>
        </div>
        <div className="at-header-actions">
          <button
            type="button"
            className="at-export-btn"
            onClick={handleExportCsv}
            disabled={customerMode && filters.contact_filter !== "all" && !String(filters.contact_filter || "").startsWith("customer_")}
          >
            Export CSV
          </button>
          {!customerMode && (
            <button
              type="button"
              className="at-export-btn"
              onClick={handleExportPdf}
              disabled={!payload.reportData?.length}
            >
              Export PDF
            </button>
          )}
        </div>
      </div>

      <form className="at-filter-card" onSubmit={handleSubmit}>
        <div className="at-filter-row">
          <div className="at-filter-group wide">
            <label htmlFor="at-account-filter">Account</label>
            <AccountSearchSelect
              options={payload.accountsHierarchy || []}
              value={filters.account_filter}
              onChange={(accountFilter) =>
                setFilters((prev) => ({ ...prev, account_filter: accountFilter }))
              }
            />
          </div>

          <div className="at-filter-group">
            <label htmlFor="at-year">Year</label>
            <select id="at-year" value={filters.year} onChange={(event) => handleYearChange(event.target.value)}>
              {(payload.availableYears || []).map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </div>

          <div className="at-filter-group">
            <label htmlFor="at-date-preset">Date Preset</label>
            <select
              id="at-date-preset"
              value={filters.date_preset}
              onChange={(event) => handleDatePresetChange(event.target.value)}
            >
              {(payload.dateRangePresets || []).map((preset) => (
                <option key={preset.value} value={preset.value}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>

          <div className="at-filter-group">
            <label htmlFor="at-start-date">From</label>
            <input
              id="at-start-date"
              type="date"
              value={filters.start_date}
              onChange={(event) =>
                setFilters((prev) => ({
                  ...prev,
                  year: event.target.value.slice(0, 4) || prev.year,
                  start_date: event.target.value,
                  date_preset: "custom",
                }))
              }
            />
          </div>

          <div className="at-filter-group">
            <label htmlFor="at-end-date">To</label>
            <input
              id="at-end-date"
              type="date"
              value={filters.end_date}
              onChange={(event) =>
                setFilters((prev) => ({
                  ...prev,
                  year: event.target.value.slice(0, 4) || prev.year,
                  end_date: event.target.value,
                  date_preset: "custom",
                }))
              }
            />
          </div>

          {customerMode ? <div className="at-filter-group wide">
            <label htmlFor="at-contact-filter">Member</label>
            <AccountSearchSelect
              id="at-contact-filter"
              placeholder="Search member..."
              emptyLabel="Member not found."
              options={[{ id: "all", name: "All members" }, ...memberOptions]}
              value={filters.contact_filter}
              onChange={(contactFilter) =>
                setFilters((prev) => ({ ...prev, contact_filter: contactFilter }))
              }
            />
          </div> : null}

          <button type="submit" className="at-update-btn" disabled={submitting}>
            {submitting ? "Updating..." : "Update Report"}
          </button>
          {customerMode ? (
            <div className="at-filter-group at-disclosure-controls">
              <span className="at-control-label">Tampilan</span>
              <div className="at-disclosure-buttons">
                <button type="button" disabled={!accountGroups.length} onClick={() => {
                  setExpandedGroups(new Set(accountGroups.map((group) => String(group.account.account_id))));
                  setExpandedMembers(new Set((payload.reportData || []).map(getMemberDisclosureKey)));
                }}>Expand All</button>
                <button type="button" disabled={!accountGroups.length} onClick={() => {
                  setExpandedGroups(new Set());
                  setExpandedMembers(new Set());
                }}>Collapse All</button>
              </div>
            </div>
          ) : null}
        </div>
      </form>

      {error ? <div className="at-error">{error}</div> : null}

      {!payload.reportData || payload.reportData.length === 0 ? (
        <div className="at-empty">
          {customerMode && !(payload.accountsHierarchy || []).some((option) => option.type === "account")
            ? "No COA found under Assets > Accounts Receivable."
            : "No transactions found for this filter."}
        </div>
      ) : (
        customerMode ? accountGroups.map((group) => (
          <details className="at-account-block at-receivable-group" key={group.account.account_id} open={expandedGroups.has(String(group.account.account_id))}>
            <summary className="at-account-header at-account-summary at-receivable-heading at-receivable-summary" onClick={(event) => {
              event.preventDefault();
              toggleDisclosure(setExpandedGroups, String(group.account.account_id));
            }}>
              <div>
                <h3 className="at-account-name">{group.account.account_name}</h3>
                <p className="at-account-path">Under: {group.account.master_name} &gt; {group.account.submenu_name}</p>
                <p className="at-normal-balance">Normal balance: {group.account.normal_balance === "credit" ? "Credit" : "Debit"}</p>
              </div>
              <div className="at-receivable-heading-side">
                <div className="at-customer-balance">
                  <small>Total piutang COA</small>
                  <strong className={group.balance >= 0 ? "at-positive" : "at-negative"}>{formatSignedMoney(group.balance)}</strong>
                </div>
                <span className="at-account-chevron" aria-hidden="true" />
              </div>
            </summary>
            <div className="at-receivable-members">
              {group.members.map((account) => <Fragment key={account.customer_id || "unassigned"}>{renderAccount(account)}</Fragment>)}
            </div>
          </details>
        )) : payload.reportData.map((account) => (
          <Fragment key={account.account_id}>{renderAccount(account)}</Fragment>
        ))
      )}
    </div>
  );
}
