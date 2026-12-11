import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  getAccountTransactionsReport,
  filterAccountTransactionsReport,
  exportAccountTransactionsCsv,
} from "../../../api/accountingApi";
import { buildAccountTransactionsRowHref } from "../../../utils/accountingReportLinks.js";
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
  const receivableSubmenu = options.find((option) => (
    option.type === "submenu" && /receivable|piutang/i.test(option.name)
  ));
  if (receivableSubmenu) return receivableSubmenu.id;

  const receivableAccount = options.find((option) => (
    option.type === "account" && /receivable|piutang/i.test(option.name)
  ));
  return receivableAccount?.id || "all";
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
    || options.find((option) => option.id === "all")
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

  const [filters, setFilters] = useState({
    year: String(now.getFullYear()),
    start_date: `${now.getFullYear()}-01-01`,
    end_date: today,
    account_filter: "all",
    contact_filter: customerMode ? "" : "all",
    date_preset: "custom",
  });
  const memberOptions = useMemo(
    () => (payload?.contacts || []).filter((contact) => String(contact.id || "").startsWith("customer_")),
    [payload?.contacts],
  );
  const selectedMember = memberOptions.find((member) => member.id === filters.contact_filter);

  useEffect(() => {
    const fetchInitial = async () => {
      setLoading(true);
      setError("");
      try {
        const query = Object.fromEntries(new URLSearchParams(location.search).entries());
        if (!customerMode) {
          delete query.contact_filter;
          delete query.contactFilter;
        }
        const requestedContact = query.contact_filter || query.contactFilter || "";
        const requestedAccount = query.account_filter || query.accountFilter || "";
        const res = await getAccountTransactionsReport(query);
        if (!res?.success) throw new Error(res?.message || "Failed to load report");
        const accountFilter = requestedAccount
          || (customerMode
            ? findReceivableAccountFilter(res.data.accountsHierarchy || [])
            : res.data.accountFilter || "all");
        const contactFilter = customerMode ? requestedContact : "all";
        let reportPayload = {
          ...res.data,
          accountFilter,
          contactFilter: customerMode ? contactFilter : "all",
        };

        if (customerMode && requestedContact && accountFilter !== res.data.accountFilter) {
          const detailRes = await filterAccountTransactionsReport({
            year: res.data.year,
            start_date: res.data.startDate,
            end_date: res.data.endDate,
            account_filter: accountFilter,
            contact_filter: requestedContact,
            date_preset: res.data.datePreset,
          });
          if (!detailRes?.success) throw new Error(detailRes?.message || "Failed to load member report");
          reportPayload = detailRes.data;
        } else if (customerMode && !requestedContact) {
          reportPayload.reportData = [];
        }

        setPayload(reportPayload);
        setFilters((prev) => ({
          ...prev,
          year: String(reportPayload.year || prev.year),
          start_date: reportPayload.startDate || prev.start_date,
          end_date: reportPayload.endDate || prev.end_date,
          account_filter: reportPayload.accountFilter || accountFilter,
          contact_filter: customerMode
            ? reportPayload.contactFilter || ""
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
        throw new Error("Pilih anggota terlebih dahulu.");
      }
      const requestFilters = customerMode ? filters : { ...filters, contact_filter: "all" };
      const res = await filterAccountTransactionsReport(requestFilters);
      if (!res?.success) throw new Error(res?.message || "Failed to filter report");
      setPayload(res.data);
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to filter report");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      if (customerMode && !String(filters.contact_filter || "").startsWith("customer_")) {
        setError("Pilih anggota sebelum mengekspor laporan.");
        return;
      }
      const exportFilters = customerMode ? filters : { ...filters, contact_filter: "all" };
      const response = await exportAccountTransactionsCsv(exportFilters);
      const filenamePrefix = customerMode ? "customer_receivable_history" : "account_transactions";
      triggerBlobDownload(response, `${filenamePrefix}_${Date.now()}.csv`);
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to export CSV");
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

  return (
    <div className="at-content">
      <div className="at-header">
        <div>
          <h1 className="at-title">{customerMode ? "Customer Receivable History" : "Account Transactions"}</h1>
          <p className="at-subtitle">
            {customerMode ? "Accounts Receivable by member" : "General Ledger Report · all contacts"}
          </p>
        </div>
        <button
          type="button"
          className="at-export-btn"
          onClick={handleExportCsv}
          disabled={customerMode && !String(filters.contact_filter || "").startsWith("customer_")}
        >
          Export CSV
        </button>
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
              options={[{ id: "", name: "Choose a member..." }, ...memberOptions]}
              value={filters.contact_filter}
              onChange={(contactFilter) =>
                setFilters((prev) => ({ ...prev, contact_filter: contactFilter }))
              }
            />
          </div> : null}

          <button type="submit" className="at-update-btn" disabled={submitting}>
            {submitting ? "Updating..." : "Update Report"}
          </button>
        </div>
      </form>

      {error ? <div className="at-error">{error}</div> : null}

      {!payload.reportData || payload.reportData.length === 0 ? (
        <div className="at-empty">
          {customerMode && !selectedMember
            ? "Choose a member to view their receivable history."
            : "No transactions found for this filter."}
        </div>
      ) : (
        payload.reportData.map((account) => {
          const balanceChange = Number(account.ending_balance || 0) - Number(account.starting_balance || 0);
          const creditNormal = account.normal_balance === "credit";
          const debitMovementClass = creditNormal ? "at-negative" : "at-positive";
          const creditMovementClass = creditNormal ? "at-positive" : "at-negative";
          return (
            <div className="at-account-block" key={account.account_id}>
              <div className="at-account-header">
                <h3 className="at-account-name">{account.account_name}</h3>
                <p className="at-account-path">
                  Under: <span>{account.master_name}</span> &gt; <span>{account.submenu_name}</span>
                </p>
                {customerMode && selectedMember ? (
                  <p className="at-member-name">Member: <span>{selectedMember.name}</span></p>
                ) : null}
                <p className="at-normal-balance">
                  Normal balance: {account.normal_balance === "credit" ? "Credit" : "Debit"}
                </p>
              </div>

              <div className="at-table-wrap">
                <table className="at-table">
                  <thead>
                    <tr>
                      <th style={{ width: 130 }}>Date</th>
                      <th>Description</th>
                      {customerMode ? <th style={{ width: 180 }}>Contact</th> : null}
                      {customerMode ? <th style={{ width: 150 }}>Invoice</th> : null}
                      <th className="num" style={{ width: 140 }}>
                        Debit
                      </th>
                      <th className="num" style={{ width: 140 }}>
                        Credit
                      </th>
                      <th className="num" style={{ width: 160 }}>
                        Balance
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="at-row-starting">
                      <td />
                      <td>Starting Balance</td>
                      {customerMode ? <td /> : null}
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
                        <td>
                          <a
                            className="at-link"
                            href={buildAccountTransactionsRowHref(account, txn.transaction_id)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {txn.description || `Transaction #${txn.transaction_id}`}
                          </a>
                        </td>
                        {customerMode ? <td>{txn.contact_name || ""}</td> : null}
                        {customerMode ? <td>{txn.invoice_number || ""}</td> : null}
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

                    <tr className="at-row-total">
                      <td />
                      <td>Totals and Ending Balance</td>
                      {customerMode ? <td /> : null}
                      {customerMode ? <td /> : null}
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
                      <td />
                      <td>Balance Change</td>
                      {customerMode ? <td /> : null}
                      {customerMode ? <td /> : null}
                      <td className={`num ${Number(account.balance_change_debit || 0) > 0 ? (balanceChange >= 0 ? "at-positive" : "at-negative") : ""}`}>
                        {Number(account.balance_change_debit || 0) > 0 ? formatMoney(account.balance_change_debit) : ""}
                      </td>
                      <td className={`num ${Number(account.balance_change_credit || 0) > 0 ? (balanceChange >= 0 ? "at-positive" : "at-negative") : ""}`}>
                        {Number(account.balance_change_credit || 0) > 0 ? formatMoney(account.balance_change_credit) : ""}
                      </td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
