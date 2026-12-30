/* eslint-disable react/prop-types */
export default function CashFlowFilters({
  filters,
  setFilters,
  availableYears,
  submitting,
  onSubmit,
  onYearChange,
}) {
  return (
    <form className="pl-filter-card" onSubmit={onSubmit}>
      <div className="pl-filter-row">
        <div className="pl-filter-group">
          <label htmlFor="cf-year">Year</label>
          <select id="cf-year" value={filters.year} onChange={(event) => onYearChange(event.target.value)}>
            {(availableYears || []).map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </div>
        <div className="pl-filter-group">
          <label htmlFor="cf-start">From</label>
          <input
            id="cf-start"
            type="date"
            value={filters.start_date}
            onChange={(event) => setFilters((previous) => ({
              ...previous,
              year: event.target.value.slice(0, 4) || previous.year,
              start_date: event.target.value,
            }))}
          />
        </div>
        <div className="pl-filter-group">
          <label htmlFor="cf-end">To</label>
          <input
            id="cf-end"
            type="date"
            value={filters.end_date}
            onChange={(event) => setFilters((previous) => ({ ...previous, end_date: event.target.value }))}
          />
        </div>
        <div className="pl-filter-group">
          <span className="pl-filter-label">Compare</span>
          <label className={`pl-compare-toggle ${filters.compare_enabled ? "active" : ""}`} htmlFor="cf-compare">
            <input
              id="cf-compare"
              type="checkbox"
              checked={filters.compare_enabled}
              onChange={(event) => setFilters((previous) => ({ ...previous, compare_enabled: event.target.checked }))}
            />
            Compare period
          </label>
        </div>
        {filters.compare_enabled ? (
          <>
            <div className="pl-filter-group">
              <label htmlFor="cf-compare-period">Comparison</label>
              <select
                id="cf-compare-period"
                value={filters.compare_period}
                onChange={(event) => setFilters((previous) => ({ ...previous, compare_period: event.target.value }))}
              >
                <option value="previous_period">Previous period</option>
                <option value="previous_year">Previous year</option>
                <option value="custom">Custom dates</option>
              </select>
            </div>
            {filters.compare_period === "custom" ? (
              <>
                <div className="pl-filter-group">
                  <label htmlFor="cf-compare-start">Compare from</label>
                  <input
                    id="cf-compare-start"
                    type="date"
                    value={filters.compare_start_date}
                    onChange={(event) => setFilters((previous) => ({ ...previous, compare_start_date: event.target.value }))}
                  />
                </div>
                <div className="pl-filter-group">
                  <label htmlFor="cf-compare-end">Compare to</label>
                  <input
                    id="cf-compare-end"
                    type="date"
                    value={filters.compare_end_date}
                    onChange={(event) => setFilters((previous) => ({ ...previous, compare_end_date: event.target.value }))}
                  />
                </div>
              </>
            ) : null}
          </>
        ) : null}
        <button type="submit" className="pl-update-btn" disabled={submitting}>
          {submitting ? "Updating..." : "Update Report"}
        </button>
      </div>
    </form>
  );
}
