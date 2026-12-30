/* eslint-disable react/prop-types */
import { buildProfitLossTransactionHref } from "../../../utils/accountingReportLinks.js";
import { buildAccountHierarchy, getAccountHierarchyTotal } from "../../../utils/accountHierarchy.js";

function formatMoney(value) {
  const amount = Number(value || 0);
  return `${amount < 0 ? "-" : ""}Rp ${Math.abs(amount).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function categoryKey(account) {
  return `${account.category_type || "account"}:${account.category_id || account.id}`;
}

function groupKey(group) {
  return String(group.submenu_id || group.submenu_name || "other");
}

function AmountColumns({ current, compared, comparisonEnabled, label }) {
  return (
    <div className="cf-amounts" aria-label={label}>
      <span className="cf-number">{formatMoney(current?.inflow || 0)}</span>
      <span className="cf-number">{formatMoney(current?.outflow || 0)}</span>
      <span className={`cf-number cf-net ${Number(current?.total || 0) < 0 ? "negative" : "positive"}`}>
        {formatMoney(current?.total || 0)}
      </span>
      {comparisonEnabled ? (
        <>
          <span className="cf-number cf-comparison-number">{formatMoney(compared?.inflow || 0)}</span>
          <span className="cf-number cf-comparison-number">{formatMoney(compared?.outflow || 0)}</span>
          <span className="cf-number cf-comparison-number">{formatMoney(compared?.total || 0)}</span>
        </>
      ) : null}
    </div>
  );
}

function mergeGroups(activity, comparedActivity, comparisonEnabled) {
  const groups = [...(activity.grouped || [])];
  if (!comparisonEnabled) return groups;
  const currentKeys = new Set(groups.map(groupKey));
  for (const group of comparedActivity?.grouped || []) {
    if (!currentKeys.has(groupKey(group))) {
      groups.push({ ...group, inflow: 0, outflow: 0, total: 0, accounts: [] });
    }
  }
  return groups;
}

function CashFlowAccountTree({ activity, group, comparedGroup, comparisonEnabled, period, registerElement }) {
  const accounts = [...(group.accounts || [])];
  if (comparisonEnabled) {
    const currentKeys = new Set(accounts.map(categoryKey));
    for (const account of comparedGroup?.accounts || []) {
      if (!currentKeys.has(categoryKey(account))) accounts.push({ ...account, inflow: 0, outflow: 0, total: 0 });
    }
  }
  const tree = buildAccountHierarchy(accounts);

  const findComparedAccount = (account) => (
    comparedGroup?.accounts?.find((candidate) => categoryKey(candidate) === categoryKey(account))
  );

  const renderNode = (node, depth = 0) => {
    const account = node.account;
    const compared = findComparedAccount(account);
    const children = node.children.map((child) => renderNode(child, depth + 1)).filter(Boolean);
    const currentNet = Number(account.total || 0);
    const comparedNet = Number(compared?.total || 0);
    const currentHasActivity = Math.abs(Number(account.inflow || 0)) >= 0.01
      || Math.abs(Number(account.outflow || 0)) >= 0.01;
    const comparedHasActivity = Math.abs(Number(compared?.inflow || 0)) >= 0.01
      || Math.abs(Number(compared?.outflow || 0)) >= 0.01;
    if (!children.length && !currentHasActivity && !comparedHasActivity) return null;

    const currentValues = {
      inflow: Number(account.inflow || 0),
      outflow: Number(account.outflow || 0),
      total: currentNet,
    };
    const comparedValues = {
      inflow: Number(compared?.inflow || 0),
      outflow: Number(compared?.outflow || 0),
      total: comparedNet,
    };
    const href = account.category_type === "other"
      ? null
      : buildProfitLossTransactionHref(account, period.startDate, period.endDate);
    const label = (
      <>
        {account.account_code ? <span className="cf-account-code">{account.account_code}</span> : null}
        {account.account_name}
        {account.is_active === false ? <span className="cf-inactive">Inactive</span> : null}
      </>
    );
    const labelContent = href
      ? <a href={href} target="_blank" rel="noreferrer" className="cf-account-link">{label}</a>
      : <span>{label}</span>;
    const paddingLeft = 20 + depth * 22;

    if (!node.children.length) {
      return (
        <div className="cf-detail-row cf-account-row" key={account.id} style={{ paddingLeft: `${paddingLeft}px` }}>
          <span className="cf-detail-label">{labelContent}</span>
          <AmountColumns current={currentValues} compared={comparedValues} comparisonEnabled={comparisonEnabled} label={account.account_name} />
        </div>
      );
    }

    const parentValues = {
      inflow: getAccountHierarchyTotal(node, (item) => Number(item.inflow || 0)),
      outflow: getAccountHierarchyTotal(node, (item) => Number(item.outflow || 0)),
      total: getAccountHierarchyTotal(node, (item) => Number(item.total || 0)),
    };
    const comparedParentValues = {
      inflow: getAccountHierarchyTotal(node, (item) => Number(findComparedAccount(item)?.inflow || 0)),
      outflow: getAccountHierarchyTotal(node, (item) => Number(findComparedAccount(item)?.outflow || 0)),
      total: getAccountHierarchyTotal(node, (item) => Number(findComparedAccount(item)?.total || 0)),
    };
    const key = `account-${activity.key}-${groupKey(group)}-${account.id}`;
    return (
      <details className="cf-account-tree" key={account.id} ref={(element) => registerElement(key, element)}>
        <summary className="cf-detail-row cf-account-tree-header" style={{ paddingLeft: `${paddingLeft}px` }}>
          <span className="cf-detail-label"><span className="cf-chevron" aria-hidden="true" />{labelContent}</span>
          <AmountColumns current={parentValues} compared={comparedParentValues} comparisonEnabled={comparisonEnabled} label={account.account_name} />
        </summary>
        {currentHasActivity || comparedHasActivity ? (
          <div className="cf-detail-row cf-account-own-row" style={{ paddingLeft: `${paddingLeft + 22}px` }}>
            <span className="cf-detail-label">Saldo langsung — {labelContent}</span>
            <AmountColumns current={currentValues} compared={comparedValues} comparisonEnabled={comparisonEnabled} label={account.account_name} />
          </div>
        ) : null}
        {children}
      </details>
    );
  };

  return tree.map((node) => renderNode(node));
}

export default function CashFlowActivities({
  activities = [],
  comparisonActivities = [],
  comparisonEnabled,
  viewMode,
  period,
  expandableElements,
}) {
  const comparedByKey = new Map(comparisonActivities.map((activity) => [activity.key, activity]));
  const registerElement = (key, element) => {
    if (element) expandableElements.current.set(key, element);
    else expandableElements.current.delete(key);
  };

  return (
    <section className={`cf-activity-card ${comparisonEnabled ? "cf-has-comparison" : ""}`} aria-label="Cash flow activities">
      <div className="cf-table-head">
        <span>Activities</span>
        <span>Cash inflow</span>
        <span>Cash outflow</span>
        <span>Net</span>
        {comparisonEnabled ? <><span>Prior inflow</span><span>Prior outflow</span><span>Prior net</span></> : null}
      </div>
      {activities.map((activity) => {
        const comparedActivity = comparedByKey.get(activity.key);
        const groups = mergeGroups(activity, comparedActivity, comparisonEnabled);
        return (
          <div className="cf-activity-section" key={activity.key}>
            <div className="cf-activity-total">
              <strong>{activity.label}</strong>
              <AmountColumns current={activity} compared={comparedActivity} comparisonEnabled={comparisonEnabled} label={activity.label} />
            </div>
            {viewMode === "details" ? (
              groups.length ? groups.map((group) => {
                const comparedGroup = comparedActivity?.grouped?.find((candidate) => groupKey(candidate) === groupKey(group));
                const hasVisibleTotal = Math.abs(Number(group.inflow || 0)) >= 0.01
                  || Math.abs(Number(group.outflow || 0)) >= 0.01
                  || Math.abs(Number(comparedGroup?.inflow || 0)) >= 0.01
                  || Math.abs(Number(comparedGroup?.outflow || 0)) >= 0.01;
                if (!hasVisibleTotal && !(group.accounts || []).length && !(comparedGroup?.accounts || []).length) return null;
                const key = `group-${activity.key}-${groupKey(group)}`;
                return (
                  <details className="cf-submenu-group" key={key} ref={(element) => registerElement(key, element)}>
                    <summary className="cf-detail-row cf-submenu-header">
                      <span className="cf-detail-label"><span className="cf-chevron" aria-hidden="true" />{group.submenu_name}</span>
                      <AmountColumns current={group} compared={comparedGroup} comparisonEnabled={comparisonEnabled} label={group.submenu_name} />
                    </summary>
                    <CashFlowAccountTree
                      activity={activity}
                      group={group}
                      comparedGroup={comparedGroup}
                      comparisonEnabled={comparisonEnabled}
                      period={period}
                      registerElement={registerElement}
                    />
                  </details>
                );
              }) : <div className="cf-empty">No cash activity in this section for the selected period.</div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
