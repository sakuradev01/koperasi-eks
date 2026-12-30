import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  exportCashFlowCsv,
  filterCashFlowReport,
  getCashFlowReport,
} from "../../../api/accountingApi";
import CashFlowActivities from "./CashFlowActivities.jsx";
import CashFlowFilters from "./CashFlowFilters.jsx";
import { CashAccountBalances, CashFlowOverview } from "./CashFlowSummary.jsx";
import { formatCashFlowMoney } from "./cashFlowFormat.js";
import "./profit-loss.css";
import "./cash-flow.css";

function toDateInputValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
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

export default function CashFlow() {
  const now = new Date();
  const today = toDateInputValue(now);
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [payload, setPayload] = useState(null);
  const expandableElements = useRef(new Map());
  const [filters, setFilters] = useState({
    year: String(now.getFullYear()),
    start_date: `${now.getFullYear()}-01-01`,
    end_date: today,
    compare_enabled: false,
    compare_period: "previous_period",
    compare_start_date: "",
    compare_end_date: "",
    view_mode: "summary",
  });

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const query = Object.fromEntries(new URLSearchParams(location.search).entries());
        const response = await getCashFlowReport(query);
        if (!response?.success) throw new Error(response?.message || "Failed to load cash flow report");
        setPayload(response.data);
        setFilters((previous) => ({
          ...previous,
          year: String(response.data.year || previous.year),
          start_date: response.data.startDate || previous.start_date,
          end_date: response.data.endDate || previous.end_date,
          compare_enabled: Boolean(response.data.compareEnabled),
          compare_period: response.data.comparePeriod || previous.compare_period,
          compare_start_date: response.data.compareStartDate || "",
          compare_end_date: response.data.compareEndDate || "",
          view_mode: response.data.viewMode || previous.view_mode,
        }));
      } catch (requestError) {
        setError(requestError?.response?.data?.message || requestError.message || "Failed to load cash flow report");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [location.search]);

  const submitFilters = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const response = await filterCashFlowReport({
        ...filters,
        compare_enabled: filters.compare_enabled ? "1" : "0",
      });
      if (!response?.success) throw new Error(response?.message || "Failed to update cash flow report");
      setPayload(response.data);
    } catch (requestError) {
      setError(requestError?.response?.data?.message || requestError.message || "Failed to update cash flow report");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = async () => {
    setError("");
    try {
      const response = await exportCashFlowCsv({
        ...filters,
        compare_enabled: filters.compare_enabled ? "1" : "0",
      });
      triggerBlobDownload(response, `cash_flow_${Date.now()}.csv`);
    } catch (requestError) {
      setError(requestError?.response?.data?.message || requestError.message || "Failed to export cash flow report");
    }
  };

  const handleYearChange = (year) => {
    setFilters((previous) => ({
      ...previous,
      year,
      start_date: `${year}-01-01`,
      end_date: year === String(now.getFullYear()) ? today : `${year}-12-31`,
    }));
  };

  const setAllExpanded = (expanded) => {
    expandableElements.current.forEach((element) => { element.open = expanded; });
  };

  const comparisonEnabled = Boolean(payload?.compareEnabled && payload?.comparisonData);
  const stats = useMemo(() => {
    if (!payload?.reportData) return [];
    return [
      { key: "inflow", label: "Gross Cash Inflow", value: payload.reportData.gross_cash_inflow, compare: payload.comparisonData?.gross_cash_inflow },
      { key: "outflow", label: "Gross Cash Outflow", value: payload.reportData.gross_cash_outflow, compare: payload.comparisonData?.gross_cash_outflow },
      { key: "net", label: "Net Cash Change", value: payload.reportData.net_cash_change, compare: payload.comparisonData?.net_cash_change },
    ];
  }, [payload]);

  if (loading) return <div className="p-6 text-sm text-gray-500">Loading Cash Flow report...</div>;
  if (!payload?.reportData) return <div className="p-6 text-sm text-red-600">{error || "Cash flow report data is unavailable."}</div>;

  const report = payload.reportData;
  return (
    <div className="pl-content cf-content">
      <div className="pl-header cf-header">
        <div>
          <p className="pl-subtitle">Cash Flow Statement</p>
          <p className="cf-period-label">{formatDate(payload.startDate)} – {formatDate(payload.endDate)}</p>
          {comparisonEnabled && payload.comparisonDates ? (
            <p className="cf-comparison-period">
              Compared with {formatDate(payload.comparisonDates.start)} – {formatDate(payload.comparisonDates.end)}
            </p>
          ) : null}
        </div>
        <button type="button" className="pl-export-btn" onClick={handleExport}>Export CSV</button>
      </div>

      <CashFlowFilters
        filters={filters}
        setFilters={setFilters}
        availableYears={payload.availableYears}
        submitting={submitting}
        onSubmit={submitFilters}
        onYearChange={handleYearChange}
      />
      <p className="cf-basis">Basis: cash and bank activity recorded in the accounting ledger.</p>
      {error ? <div className="cf-error" role="alert">{error}</div> : null}

      <div className="pl-stats-strip cf-stats-strip">
        {stats.map((stat) => (
          <div className="pl-stat-item" key={stat.key}>
            <div className="pl-stat-label">{stat.label}</div>
            <div className={`pl-stat-value ${stat.key === "outflow" || Number(stat.value) < 0 ? "negative" : "positive"}`}>
              {formatCashFlowMoney(stat.value)}
            </div>
            {comparisonEnabled ? <small className="cf-stat-compare">Compared: {formatCashFlowMoney(stat.compare)}</small> : null}
          </div>
        ))}
      </div>

      <div className="pl-tabs-container">
        <div className="pl-tabs-toolbar">
          <div className="pl-tabs" role="group" aria-label="Cash flow view">
            <button type="button" className={`pl-tab ${filters.view_mode === "summary" ? "active" : ""}`} aria-pressed={filters.view_mode === "summary"} onClick={() => setFilters((previous) => ({ ...previous, view_mode: "summary" }))}>Summary</button>
            <button type="button" className={`pl-tab ${filters.view_mode === "details" ? "active" : ""}`} aria-pressed={filters.view_mode === "details"} onClick={() => setFilters((previous) => ({ ...previous, view_mode: "details" }))}>Details</button>
          </div>
          {filters.view_mode === "details" ? (
            <div className="pl-details-actions" role="group" aria-label="Cash flow detail controls">
              <button type="button" onClick={() => setAllExpanded(true)}>Expand all</button>
              <button type="button" onClick={() => setAllExpanded(false)}>Collapse all</button>
            </div>
          ) : null}
        </div>
      </div>

      <CashFlowOverview report={report} startDate={payload.startDate} endDate={payload.endDate} />
      {report.data_quality?.split_mismatch_count > 0 ? (
        <div className="cf-data-note" role="status">
          {report.data_quality.split_mismatch_count} split transaction(s) have totals that differ from the parent transaction. The cash ledger amount stays intact, and unmatched amounts appear under other cash movements.
        </div>
      ) : null}
      <CashFlowActivities
        activities={report.activities}
        comparisonActivities={payload.comparisonData?.activities || []}
        comparisonEnabled={comparisonEnabled}
        viewMode={filters.view_mode}
        period={{ startDate: payload.startDate, endDate: payload.endDate }}
        expandableElements={expandableElements}
      />
      <CashAccountBalances accounts={report.cash_accounts} />
    </div>
  );
}
