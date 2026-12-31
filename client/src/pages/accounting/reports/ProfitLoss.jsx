import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  getProfitLossReport,
  filterProfitLossReport,
  exportProfitLossCsv,
} from "../../../api/accountingApi";
import {
  addAccountingReportTable,
  createAccountingReportPdf,
  saveAccountingReportPdf,
} from "../../../utils/accountingReportPdf.js";
import { buildProfitLossTransactionHref } from "../../../utils/accountingReportLinks.js";
import { buildAccountHierarchy, getAccountHierarchyTotal } from "../../../utils/accountHierarchy.js";
import "./profit-loss.css";

function toDateInputValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatMoney(value) {
  return `Rp ${Number(value || 0).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPercent(value) {
  return `${Number(value || 0).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

function formatReportDate(value) {
  if (!value) return "";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
  });
}

function calcChange(currentValue, compareValue) {
  const current = Number(currentValue || 0);
  const compare = Number(compareValue || 0);
  if (Math.abs(compare) < 0.000001) return Math.abs(current) < 0.000001 ? 0 : null;
  return ((current - compare) / Math.abs(compare)) * 100;
}

function formatChange(currentValue, compareValue) {
  const change = calcChange(currentValue, compareValue);
  return change === null ? "Baru" : `${change.toFixed(2)}%`;
}

function getChangeTone(currentValue, compareValue) {
  const change = calcChange(currentValue, compareValue);
  return change === null || change >= 0 ? "positive" : "negative";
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

export default function ProfitLoss() {
  const now = new Date();
  const today = toDateInputValue(now);
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [payload, setPayload] = useState(null);
  const expandableGroupElements = useRef(new Map());

  const [filters, setFilters] = useState({
    year: String(now.getFullYear()),
    start_date: `${now.getFullYear()}-01-01`,
    end_date: today,
    compare_enabled: false,
    compare_period: "custom",
    compare_start_date: "",
    compare_end_date: "",
    view_mode: "summary",
  });

  useEffect(() => {
    const fetchInitial = async () => {
      setLoading(true);
      setError("");
      try {
        const query = Object.fromEntries(new URLSearchParams(location.search).entries());
        const res = await getProfitLossReport(query);
        if (!res?.success) throw new Error(res?.message || "Failed to load report");
        setPayload(res.data);
        setFilters((prev) => ({
          ...prev,
          year: String(res.data.year || prev.year),
          start_date: res.data.startDate || prev.start_date,
          end_date: res.data.endDate || prev.end_date,
          compare_enabled: !!res.data.compareEnabled,
          compare_period: res.data.comparePeriod || prev.compare_period,
          compare_start_date: res.data.compareStartDate || "",
          compare_end_date: res.data.compareEndDate || "",
          view_mode: res.data.viewMode || prev.view_mode,
        }));
      } catch (err) {
        setError(err?.response?.data?.message || err.message || "Failed to load report");
      } finally {
        setLoading(false);
      }
    };
    fetchInitial();
  }, [location.search]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const requestPayload = {
        ...filters,
        compare_enabled: filters.compare_enabled ? "1" : "0",
      };
      const res = await filterProfitLossReport(requestPayload);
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
      const params = {
        ...filters,
        compare_enabled: filters.compare_enabled ? "1" : "0",
      };
      const response = await exportProfitLossCsv(params);
      triggerBlobDownload(response, `profit_loss_${Date.now()}.csv`);
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to export CSV");
    }
  };

  const handleExportPdf = () => {
    if (!payload?.reportData) return;

    try {
      const compared = !!payload.compareEnabled && !!payload.comparisonData;
      const subtitle = [
        `${formatReportDate(payload.startDate)} – ${formatReportDate(payload.endDate)}`,
        compared && payload.comparisonDates?.start && payload.comparisonDates?.end
          ? `Compare: ${formatReportDate(payload.comparisonDates.start)} – ${formatReportDate(payload.comparisonDates.end)}`
          : "",
      ].filter(Boolean).join("  |  ");
      const doc = createAccountingReportPdf("Profit & Loss", subtitle);
      const body = [];
      const rowStyles = [];
      const rowStyle = {
        section: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: "bold" },
        group: { fillColor: [239, 246, 255], textColor: [30, 64, 175], fontStyle: "bold" },
        parent: { fillColor: [248, 250, 252], textColor: [30, 41, 59], fontStyle: "bold" },
        total: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: "bold" },
        gross: { fillColor: [209, 250, 229], textColor: [4, 120, 87], fontStyle: "bold" },
        net: { fillColor: [30, 64, 175], textColor: [255, 255, 255], fontStyle: "bold" },
      };
      const addRow = (kind, label, currentValue, compareValue = 0) => {
        body.push([
          label,
          formatMoney(currentValue),
          ...(compared ? [formatMoney(compareValue), formatChange(currentValue, compareValue)] : []),
        ]);
        rowStyles.push(rowStyle[kind] || null);
      };
      const accountCompareValue = (sectionKey, account) => {
        if (!compared) return 0;
        const key = `${account.category_type || "account"}:${account.category_id || account.id}`;
        const accountRows = payload.comparisonData[sectionKey]?.accounts || [];
        return Number(accountRows.find((row) => (
          `${row.category_type || "account"}:${row.category_id || row.id}` === key
        ))?.total || 0);
      };
      const sections = [
        { key: "income", label: "Income", totalKey: "total_income" },
        { key: "cogs", label: "Cost of Goods Sold", totalKey: "total_cogs" },
        { key: "operating_expenses", label: "Operating Expenses", totalKey: "total_operating_expenses" },
      ];

      for (const section of sections) {
        const currentSection = payload.reportData[section.key] || {};
        const compareSection = payload.comparisonData?.[section.key] || {};
        const groupMap = new Map((currentSection.grouped || []).map((group) => [
          String(group.submenu_id || group.submenu_name || section.key),
          { ...group, accounts: [...(group.accounts || [])] },
        ]));
        if (compared) {
          for (const compareGroup of compareSection.grouped || []) {
            const key = String(compareGroup.submenu_id || compareGroup.submenu_name || section.key);
            const group = groupMap.get(key) || { ...compareGroup, accounts: [] };
            const accountIds = new Set(group.accounts.map((account) => String(account.id)));
            for (const account of compareGroup.accounts || []) {
              if (!accountIds.has(String(account.id))) {
                group.accounts.push({ ...account, total: 0 });
                accountIds.add(String(account.id));
              }
            }
            groupMap.set(key, group);
          }
        }

        const sectionTotal = Number(payload.reportData[section.totalKey] || 0);
        const compareSectionTotal = Number(payload.comparisonData?.[section.totalKey] || 0);
        addRow("section", section.label, sectionTotal, compareSectionTotal);

        for (const group of groupMap.values()) {
          const accounts = group.accounts || [];
          const visibleAccounts = accounts.filter((account) => (
            Math.abs(Number(account.total || 0)) >= 0.01
            || Math.abs(accountCompareValue(section.key, account)) >= 0.01
          ));
          if (!visibleAccounts.length) continue;

          const groupTotal = visibleAccounts.reduce((sum, account) => sum + Number(account.total || 0), 0);
          const compareGroupTotal = visibleAccounts.reduce(
            (sum, account) => sum + accountCompareValue(section.key, account),
            0,
          );
          addRow("group", group.submenu_name || "Direct posting", groupTotal, compareGroupTotal);

          const renderAccountNode = (node, depth = 0) => {
            const account = node.account;
            const accountTotal = Number(account.total || 0);
            const compareTotal = accountCompareValue(section.key, account);
            const children = node.children || [];
            const label = [account.account_code, account.account_name].filter(Boolean).join(" ");
            if (!children.length) {
              if (Math.abs(accountTotal) < 0.01 && Math.abs(compareTotal) < 0.01) return;
              addRow("account", `${"  ".repeat(depth + 1)}${label}`, accountTotal, compareTotal);
              return;
            }

            const parentTotal = getAccountHierarchyTotal(node, (item) => item.total);
            const compareParentTotal = getAccountHierarchyTotal(node, (item) => accountCompareValue(section.key, item));
            addRow("parent", `${"  ".repeat(depth + 1)}${label}`, parentTotal, compareParentTotal);
            if (Math.abs(accountTotal) >= 0.01 || Math.abs(compareTotal) >= 0.01) {
              addRow("account", `${"  ".repeat(depth + 2)}Saldo langsung — ${label}`, accountTotal, compareTotal);
            }
            children.forEach((child) => renderAccountNode(child, depth + 1));
          };

          buildAccountHierarchy(visibleAccounts).forEach((node) => renderAccountNode(node));
        }
      }

      addRow("gross", `Gross Profit (${formatPercent(payload.reportData.gross_profit_percentage)})`, payload.reportData.gross_profit, payload.comparisonData?.gross_profit || 0);
      addRow("net", `Net Profit (${formatPercent(payload.reportData.net_profit_percentage)})`, payload.reportData.net_profit, payload.comparisonData?.net_profit || 0);

      addAccountingReportTable(doc, {
        title: "Profit & Loss",
        subtitle,
        head: compared
          ? ["Account", "Current Amount", "Comparison Amount", "Change"]
          : ["Account", "Amount"],
        body,
        rowStyles,
        columnStyles: compared
          ? { 0: { cellWidth: 390 }, 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } }
          : { 0: { cellWidth: 485 }, 1: { halign: "right" } },
      });
      saveAccountingReportPdf(doc, `Laporan_Laba_Rugi_${payload.startDate}_${payload.endDate}.pdf`);
    } catch (err) {
      setError(err?.message || "Failed to export PDF");
    }
  };

  const handleYearChange = (year) => {
    setFilters((prev) => ({
      ...prev,
      year,
      start_date: `${year}-01-01`,
      end_date: year === String(now.getFullYear()) ? today : `${year}-12-31`,
    }));
  };

  const setAllAccountGroupsOpen = (open) => {
    expandableGroupElements.current.forEach((element) => {
      element.open = open;
    });
  };

  const comparisonTotal = (section, account) => {
    if (!payload?.comparisonData) return undefined;
    const rows = payload.comparisonData[section]?.accounts || [];
    const key = `${account.category_type || "account"}:${account.category_id || account.id}`;
    const comparison = rows.find((row) => `${row.category_type || "account"}:${row.category_id || row.id}` === key);
    return comparison?.total ?? 0;
  };

  const comparisonEnabled = !!payload?.compareEnabled;

  const summaryCards = useMemo(() => {
    const reportData = payload?.reportData;
    if (!reportData) return [];
    return [
      { label: "Income", value: reportData.total_income, operator: "−" },
      { label: "Cost of Goods Sold", value: reportData.total_cogs, operator: "−" },
      {
        label: "Operating Expenses",
        value: reportData.total_operating_expenses,
        operator: "=",
      },
      {
        label: "Net Profit",
        value: reportData.net_profit,
        className: reportData.net_profit >= 0 ? "positive" : "negative",
      },
    ];
  }, [payload]);

  const renderComparisonColumns = (currentValue, compareValue) => (
    comparisonEnabled ? (
      <>
        <span className="pl-amount">{formatMoney(compareValue)}</span>
        <span className={`pl-change ${getChangeTone(currentValue, compareValue)}`}>
          {formatChange(currentValue, compareValue)}
        </span>
      </>
    ) : null
  );

  const renderAccountGroups = (sectionKey) => {
    const groupMap = new Map();
    for (const group of payload.reportData[sectionKey]?.grouped || []) {
      const key = String(group.submenu_id || group.submenu_name || sectionKey);
      groupMap.set(key, { ...group, accounts: [...(group.accounts || [])] });
    }
    if (comparisonEnabled) {
      for (const comparedGroup of payload.comparisonData?.[sectionKey]?.grouped || []) {
        const key = String(comparedGroup.submenu_id || comparedGroup.submenu_name || sectionKey);
        const group = groupMap.get(key) || { ...comparedGroup, accounts: [] };
        const accountIds = new Set(group.accounts.map((account) => String(account.id)));
        for (const account of comparedGroup.accounts || []) {
          if (!accountIds.has(String(account.id))) {
            group.accounts.push({ ...account, total: 0 });
            accountIds.add(String(account.id));
          }
        }
        groupMap.set(key, group);
      }
    }
    const groups = [...groupMap.values()];
    return groups.map((group) => {
      const visibleAccounts = (group.accounts || []).filter((account) => (
        Math.abs(Number(account.total || 0)) >= 0.01
        || (comparisonEnabled && Math.abs(Number(comparisonTotal(sectionKey, account) || 0)) >= 0.01)
      ));
      if (!visibleAccounts.length) return null;

      const groupTotal = visibleAccounts.reduce((sum, account) => sum + Number(account.total || 0), 0);
      const comparisonGroupTotal = comparisonEnabled
        ? visibleAccounts.reduce((sum, account) => sum + Number(comparisonTotal(sectionKey, account) || 0), 0)
        : 0;
      const groupKey = group.submenu_id || group.submenu_name || sectionKey;
      const renderAccountNode = (node, depth = 0) => {
        const account = node.account;
        const accountComparison = comparisonTotal(sectionKey, account) || 0;
        const accountTotal = Number(account.total || 0);
        const compareTotal = comparisonEnabled ? Number(accountComparison) : 0;
        const children = node.children
          .map((child) => renderAccountNode(child, depth + 1))
          .filter(Boolean);
        const hasVisibleAmount = Math.abs(accountTotal) >= 0.01 || Math.abs(compareTotal) >= 0.01;
        if (!children.length && !hasVisibleAmount) return null;

        const rowPadding = `${54 + depth * 22}px`;
        const accountHref = buildProfitLossTransactionHref(account, payload.startDate, payload.endDate);
        const accountLabel = (
          <>
            {account.account_code ? (
              <span className="pl-account-code">{account.account_code}</span>
            ) : null}
            {account.account_name}
            {account.is_active === false ? (
              <span className="pl-inactive-badge">Inactive</span>
            ) : null}
          </>
        );

        if (!node.children.length) {
          return (
            <div
              className="pl-report-row pl-account-row"
              key={account.id}
              style={{ paddingLeft: rowPadding }}
            >
              <span className="pl-account-name">
                <a className="pl-link" href={accountHref} target="_blank" rel="noreferrer">
                  {accountLabel}
                </a>
              </span>
              <span className="pl-amount">{formatMoney(accountTotal)}</span>
              {renderComparisonColumns(accountTotal, accountComparison)}
            </div>
          );
        }

        const parentTotal = getAccountHierarchyTotal(node, (item) => item.total);
        const compareParentTotal = comparisonEnabled
          ? getAccountHierarchyTotal(node, (item) => comparisonTotal(sectionKey, item))
          : 0;
        const elementKey = `account-${sectionKey}-${account.id}`;
        return (
          <details
            className="pl-account-tree-group"
            key={account.id}
            ref={(element) => {
              if (element) expandableGroupElements.current.set(elementKey, element);
              else expandableGroupElements.current.delete(elementKey);
            }}
          >
            <summary className="pl-report-row pl-account-tree-header" style={{ paddingLeft: rowPadding }}>
              <span className="pl-submenu-label">
                <span className="pl-submenu-chevron" aria-hidden="true" />
                {accountLabel}
              </span>
              <span className="pl-amount">{formatMoney(parentTotal)}</span>
              {renderComparisonColumns(parentTotal, compareParentTotal)}
            </summary>
            {hasVisibleAmount ? (
              <div
                className="pl-report-row pl-account-row pl-account-own-row"
                style={{ paddingLeft: `${76 + depth * 22}px` }}
              >
                <span className="pl-account-name">
                  <a className="pl-link" href={accountHref} target="_blank" rel="noreferrer">
                    Saldo langsung — {accountLabel}
                  </a>
                </span>
                <span className="pl-amount">{formatMoney(accountTotal)}</span>
                {renderComparisonColumns(accountTotal, accountComparison)}
              </div>
            ) : null}
            {children}
          </details>
        );
      };
      const accountTree = buildAccountHierarchy(group.accounts || []);
      return (
        <details
          className="pl-submenu-group"
          key={`${sectionKey}-${groupKey}`}
          ref={(element) => {
            const elementKey = `${sectionKey}-${groupKey}`;
            if (element) {
              expandableGroupElements.current.set(elementKey, element);
            } else {
              expandableGroupElements.current.delete(elementKey);
            }
          }}
        >
          <summary className="pl-report-row pl-submenu-header">
            <span className="pl-submenu-label">
              <span className="pl-submenu-chevron" aria-hidden="true" />
              {group.submenu_name || "Direct posting"}
            </span>
            <span className="pl-amount">{formatMoney(groupTotal)}</span>
            {renderComparisonColumns(groupTotal, comparisonGroupTotal)}
          </summary>
          {accountTree.map((node) => renderAccountNode(node))}
        </details>
      );
    });
  };

  if (loading) {
    return <div className="p-6 text-sm text-gray-500">Loading Profit &amp; Loss report...</div>;
  }

  if (!payload?.reportData) {
    return <div className="p-6 text-sm text-red-600">{error || "Report data is unavailable."}</div>;
  }

  return (
    <div className="pl-content">
      <div className="pl-header">
        <p className="pl-subtitle">Income Statement Report</p>
        <div className="pl-header-actions">
          <button type="button" className="pl-export-btn" onClick={handleExportCsv}>
            Export CSV
          </button>
          <button type="button" className="pl-export-btn" onClick={handleExportPdf}>
            Export PDF
          </button>
        </div>
      </div>

      <form className="pl-filter-card" onSubmit={handleSubmit}>
        <div className="pl-filter-row">
          <div className="pl-filter-group">
            <label htmlFor="pl-year">Year</label>
            <select
              id="pl-year"
              value={filters.year}
              onChange={(event) => handleYearChange(event.target.value)}
            >
              {(payload.availableYears || []).map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </div>
          <div className="pl-filter-group">
            <label htmlFor="pl-start-date">From</label>
            <input
              id="pl-start-date"
              type="date"
              value={filters.start_date}
              onChange={(event) => setFilters((prev) => ({
                ...prev,
                year: event.target.value.slice(0, 4) || prev.year,
                start_date: event.target.value,
              }))}
            />
          </div>
          <div className="pl-filter-group">
            <label htmlFor="pl-end-date">To</label>
            <input
              id="pl-end-date"
              type="date"
              value={filters.end_date}
              onChange={(event) => setFilters((prev) => ({
                ...prev,
                end_date: event.target.value,
              }))}
            />
          </div>
          <div className="pl-filter-group">
            <span className="pl-filter-label">Compare</span>
            <label className={`pl-compare-toggle ${filters.compare_enabled ? "active" : ""}`} htmlFor="pl-compare-enabled">
              <input
                id="pl-compare-enabled"
                type="checkbox"
                checked={filters.compare_enabled}
                onChange={(event) => setFilters((prev) => ({ ...prev, compare_enabled: event.target.checked }))}
              />
              Compare to prior period
            </label>
          </div>
          {filters.compare_enabled ? (
            <>
              <div className="pl-filter-group">
                <label htmlFor="pl-compare-start">Compare From</label>
                <input
                  id="pl-compare-start"
                  type="date"
                  value={filters.compare_start_date}
                  onChange={(event) =>
                    setFilters((prev) => ({ ...prev, compare_start_date: event.target.value }))
                  }
                />
              </div>
              <div className="pl-filter-group">
                <label htmlFor="pl-compare-end">Compare To</label>
                <input
                  id="pl-compare-end"
                  type="date"
                  value={filters.compare_end_date}
                  onChange={(event) =>
                    setFilters((prev) => ({ ...prev, compare_end_date: event.target.value }))
                  }
                />
              </div>
            </>
          ) : null}
          <button type="submit" className="pl-update-btn" disabled={submitting}>
            {submitting ? "Updating..." : "Update Report"}
          </button>
        </div>
      </form>

      <p className="mb-3 text-xs text-gray-500">Basis: transaksi yang sudah dicatat di accounting ledger.</p>

      {error ? <div className="mb-3 text-sm text-red-600">{error}</div> : null}

      <div className="pl-stats-strip">
        {summaryCards.map((card) => (
          <div key={card.label} className="pl-stat-item">
            <div className="pl-stat-label">{card.label}</div>
            <div className={`pl-stat-value ${card.className || ""}`}>{formatMoney(card.value)}</div>
            {card.operator ? <div className="pl-stat-operator">{card.operator}</div> : null}
          </div>
        ))}
      </div>

      <div className="pl-tabs-container">
        <div className="pl-tabs-toolbar">
          <div className="pl-tabs" role="group" aria-label="Report view">
            <button
              type="button"
              className={`pl-tab ${filters.view_mode === "summary" ? "active" : ""}`}
              aria-pressed={filters.view_mode === "summary"}
              onClick={() => setFilters((prev) => ({ ...prev, view_mode: "summary" }))}
            >
              Summary
            </button>
            <button
              type="button"
              className={`pl-tab ${filters.view_mode === "details" ? "active" : ""}`}
              aria-pressed={filters.view_mode === "details"}
              onClick={() => setFilters((prev) => ({ ...prev, view_mode: "details" }))}
            >
              Details
            </button>
          </div>
          {filters.view_mode === "details" ? (
            <div className="pl-details-actions" role="group" aria-label="Detail controls">
              <button type="button" onClick={() => setAllAccountGroupsOpen(true)}>
                Expand all
              </button>
              <button type="button" onClick={() => setAllAccountGroupsOpen(false)}>
                Collapse all
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div className={`pl-report-card ${comparisonEnabled ? "pl-comparison-enabled" : ""}`}>
        <div className="pl-report-header">
          <span>Accounts</span>
          <span className="pl-amount">
            {formatReportDate(payload.startDate)} – {formatReportDate(payload.endDate)}
          </span>
          {comparisonEnabled ? (
            <>
              <span className="pl-amount">
                {formatReportDate(payload.comparisonDates?.start)} – {formatReportDate(payload.comparisonDates?.end)}
              </span>
              <span className="pl-change">Change</span>
            </>
          ) : null}
        </div>

        {[
          {
            key: "income",
            label: "Income",
            total: payload.reportData.total_income,
            compareTotal: payload.comparisonData?.total_income || 0,
          },
          {
            key: "cogs",
            label: "Cost of Goods Sold",
            total: payload.reportData.total_cogs,
            compareTotal: payload.comparisonData?.total_cogs || 0,
          },
          {
            key: "operating_expenses",
            label: "Operating Expenses",
            total: payload.reportData.total_operating_expenses,
            compareTotal: payload.comparisonData?.total_operating_expenses || 0,
          },
        ].map((section) => (
          <div className="pl-report-section" key={section.key}>
            <div className="pl-report-row section-header">
              <span>{section.label}</span>
              <span className="pl-amount">{formatMoney(section.total)}</span>
              {renderComparisonColumns(section.total, section.compareTotal)}
            </div>
            {filters.view_mode === "details" ? renderAccountGroups(section.key) : null}
          </div>
        ))}

        <div className="pl-report-row section-total pl-gross-profit">
          <span className="pl-total-label">
            Gross Profit
            <small>As a percentage of Total Income</small>
          </span>
          <span className={`pl-total-amount ${payload.reportData.gross_profit >= 0 ? "positive" : "negative"}`}>
            {formatMoney(payload.reportData.gross_profit)}
            <small>{formatPercent(payload.reportData.gross_profit_percentage)}</small>
          </span>
          {renderComparisonColumns(
            payload.reportData.gross_profit,
            payload.comparisonData?.gross_profit || 0,
          )}
        </div>

        <div className="pl-report-row grand-total">
          <span className="pl-total-label">
            Net Profit
            <small>As a percentage of Total Income</small>
          </span>
          <span className="pl-total-amount">
            {formatMoney(payload.reportData.net_profit)}
            <small>{formatPercent(payload.reportData.net_profit_percentage)}</small>
          </span>
          {renderComparisonColumns(
            payload.reportData.net_profit,
            payload.comparisonData?.net_profit || 0,
          )}
        </div>
      </div>
    </div>
  );
}
