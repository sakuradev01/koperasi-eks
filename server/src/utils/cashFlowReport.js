import {
  cashFlowMovement,
  categoryBalanceMovement,
  normalBalanceMovement,
  roundReportMoney,
} from "./accountingReportMath.js";

const CASH_ASSET_SUBMENUS = new Set([
  "Cash and Bank",
  "Cash on Hand",
  "Bank Accounts",
  "Money in Transit",
]);

const INVESTING_ASSET_SUBMENUS = new Set([
  "Property, Plant, Equipment",
  "Depreciation and Amortization",
  "Property and Equipment",
  "Fixed Assets",
  "Long-term Assets",
  "Other Long-Term Asset",
  "Investments",
]);

const FINANCING_LIABILITY_SUBMENUS = new Set([
  "Loan and Line of Credit",
  "Long Term Liabilities",
  "Long-term Liabilities",
  "Notes Payable",
  "Loans Payable",
  "Other Long-Term Liability",
  "Due to You and Other Business Owners",
]);

const ACTIVITY_DEFINITIONS = [
  { key: "operating", label: "Operating Activities" },
  { key: "investing", label: "Investing Activities" },
  { key: "financing", label: "Financing Activities" },
];

function idOf(value) {
  if (value === undefined || value === null) return "";
  return typeof value === "object" && typeof value.toString === "function"
    ? value.toString()
    : String(value);
}

function amountOf(value) {
  const amount = Number(value || 0);
  return Number.isFinite(amount) ? Math.abs(amount) : 0;
}

function isValidDate(value) {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) ? date : null;
}

function isCashAccount(account) {
  return account?.masterName === "Assets" && CASH_ASSET_SUBMENUS.has(account.submenuName);
}

function categoryDetails(posting, coaContext) {
  const categoryId = idOf(posting?.categoryId);
  const categoryType = String(posting?.categoryType || "");
  if (!categoryId || !["account", "submenu", "master"].includes(categoryType)) return null;

  let account = null;
  let submenu = null;
  let master = null;
  if (categoryType === "account") {
    account = coaContext.accountMap.get(categoryId) || null;
    if (!account) return null;
    submenu = coaContext.submenuMap.get(account.submenuId) || null;
    master = coaContext.masterMap.get(submenu?.masterId) || null;
  } else if (categoryType === "submenu") {
    submenu = coaContext.submenuMap.get(categoryId) || null;
    if (!submenu) return null;
    master = coaContext.masterMap.get(submenu.masterId) || null;
  } else {
    master = coaContext.masterMap.get(categoryId) || null;
    if (!master) return null;
  }

  const masterName = account?.masterName || submenu?.masterName || master?.masterName || "";
  const submenuName = account?.submenuName || submenu?.submenuName || masterName;
  const name = account?.accountName || submenuName || masterName;
  const isCash = categoryType === "account" && isCashAccount(account);
  const investmentText = `${account?.accountName || ""} ${submenuName || ""}`;
  const isInvestingAsset = masterName === "Assets" && (
    INVESTING_ASSET_SUBMENUS.has(submenuName)
    || /property|plant|equipment|fixed asset|asset tetap|kendaraan|bangunan|mesin|peralatan|investasi/i.test(investmentText)
  );
  const isFinancingLiability = masterName === "Liabilities" && (
    FINANCING_LIABILITY_SUBMENUS.has(submenuName)
    || /simpanan|tabungan|dana anggota|member deposit|member saving|share capital|pinjaman anggota/i.test(investmentText)
  );
  const activityKey = masterName === "Equity" || isFinancingLiability
    ? "financing"
    : isInvestingAsset
      ? "investing"
      : "operating";

  return {
    id: categoryId,
    category_id: categoryId,
    category_type: categoryType,
    account_code: account?.accountCode || "",
    account_name: name || "Other cash flow",
    submenu_id: account?.submenuId || submenu?.id || "",
    submenu_name: submenuName || "Other",
    master_name: masterName,
    is_active: account?.isActive !== false,
    is_cash: isCash,
    activity_key: activityKey,
  };
}

function makeActivityState(definition) {
  return { ...definition, inflow: 0, outflow: 0, groupedRows: new Map() };
}

function addFlow(activityStates, detail, signedAmount) {
  if (!detail || detail.is_cash) return;
  const activity = activityStates.get(detail.activity_key) || activityStates.get("operating");
  const amount = roundReportMoney(Math.abs(Number(signedAmount || 0)));
  if (amount < 0.005) return;

  const direction = signedAmount >= 0 ? "inflow" : "outflow";
  activity[direction] = roundReportMoney(activity[direction] + amount);
  const groupKey = String(detail.submenu_id || detail.submenu_name || "other");
  let group = activity.groupedRows.get(groupKey);
  if (!group) {
    group = {
      submenu_id: detail.submenu_id || "",
      submenu_name: detail.submenu_name || "Other",
      accounts: new Map(),
    };
    activity.groupedRows.set(groupKey, group);
  }

  const rowKey = `${detail.category_type}:${detail.category_id}`;
  let row = group.accounts.get(rowKey);
  if (!row) {
    row = {
      id: detail.id,
      category_id: detail.category_id,
      category_type: detail.category_type,
      account_code: detail.account_code,
      account_name: detail.account_name,
      submenu_id: detail.submenu_id,
      submenu_name: detail.submenu_name,
      master_name: detail.master_name,
      is_active: detail.is_active,
      inflow: 0,
      outflow: 0,
      total: 0,
    };
    group.accounts.set(rowKey, row);
  }
  row[direction] = roundReportMoney(row[direction] + amount);
  row.total = roundReportMoney(row.inflow - row.outflow);
}

function addUnallocatedFlow(activityStates, signedAmount, label = "Other cash movements") {
  addFlow(activityStates, {
    id: `unallocated-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    category_id: `unallocated-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    category_type: "other",
    account_code: "",
    account_name: label,
    submenu_id: "unallocated",
    submenu_name: "Other / Unallocated",
    master_name: "Other",
    is_active: true,
    is_cash: false,
    activity_key: "operating",
  }, signedAmount);
}

function addAllocatedPostings(activityStates, signedAmount, postings, coaContext, fallbackLabel) {
  const candidates = (postings || []).map((posting) => ({
    posting,
    amount: amountOf(posting?.amount),
    detail: categoryDetails(posting, coaContext),
  })).filter((candidate) => candidate.amount > 0);

  const total = candidates.reduce((sum, candidate) => sum + candidate.amount, 0);
  if (total <= 0) {
    addUnallocatedFlow(activityStates, signedAmount, fallbackLabel);
    return;
  }

  const magnitude = Math.abs(Number(signedAmount || 0));
  const allocatable = Math.min(roundReportMoney(magnitude), roundReportMoney(total));
  let remaining = allocatable;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const allocated = index === candidates.length - 1
      ? remaining
      : total > magnitude
        ? roundReportMoney(allocatable * candidate.amount / total)
        : Math.min(remaining, roundReportMoney(candidate.amount));
    remaining = roundReportMoney(remaining - allocated);
    const signedAllocation = signedAmount >= 0 ? allocated : -allocated;
    if (candidate.detail) addFlow(activityStates, candidate.detail, signedAllocation);
    else addUnallocatedFlow(activityStates, signedAllocation, fallbackLabel);
  }
  const unallocated = roundReportMoney(magnitude - allocatable);
  if (unallocated > 0.005) {
    addUnallocatedFlow(activityStates, signedAmount >= 0 ? unallocated : -unallocated, fallbackLabel);
  }
}

function calculateCashAccountBalance(account, asOfDate, transactionsContext) {
  let balance = 0;
  for (const transaction of transactionsContext.transactions || []) {
    const transactionDate = isValidDate(transaction.transactionDate);
    if (!transactionDate || transactionDate > asOfDate) continue;
    if (idOf(transaction.accountId) === account.id) {
      balance += cashFlowMovement(transaction.transactionType, transaction.amount);
    }

    const postings = transaction.isSplit
      ? transactionsContext.splitsByTransactionId.get(idOf(transaction._id)) || []
      : [transaction];
    for (const posting of postings) {
      if (posting.categoryType !== "account" || idOf(posting.categoryId) !== account.id) continue;
      balance += categoryBalanceMovement("Assets", transaction.transactionType, posting.amount ?? transaction.amount);
    }
  }

  for (const entry of transactionsContext.journalEntries || []) {
    const entryDate = isValidDate(entry.transactionDate);
    if (!entryDate || entryDate > asOfDate) continue;
    for (const line of entry.lines || []) {
      if (idOf(line.accountId) === account.id) {
        balance += normalBalanceMovement("Assets", line.debit, line.credit);
      }
    }
  }
  return roundReportMoney(balance);
}

function getCashAccountSnapshots(asOfDate, startDate, coaContext, transactionsContext) {
  const openingDate = new Date(startDate.getTime() - 1);
  const accounts = coaContext.accounts.filter(isCashAccount).map((account) => {
    const openingBalance = calculateCashAccountBalance(account, openingDate, transactionsContext);
    const endingBalance = calculateCashAccountBalance(account, asOfDate, transactionsContext);
    return {
      id: account.id,
      account_code: account.accountCode || "",
      account_name: account.accountName,
      submenu_name: account.submenuName,
      currency: account.currency || "Rp",
      starting_balance: openingBalance,
      ending_balance: endingBalance,
      net_cash_change: roundReportMoney(endingBalance - openingBalance),
    };
  });

  return {
    accounts,
    startingBalance: roundReportMoney(accounts.reduce((sum, account) => sum + account.starting_balance, 0)),
    endingBalance: roundReportMoney(accounts.reduce((sum, account) => sum + account.ending_balance, 0)),
  };
}

function allocateJournalDirection(activityStates, amount, counterLines, direction, coaContext) {
  const candidates = (counterLines || []).map((line) => ({
    line,
    amount: amountOf(direction === "inflow" ? line.credit : line.debit),
    detail: categoryDetails({ categoryType: "account", categoryId: line.accountId }, coaContext),
  })).filter((candidate) => candidate.amount > 0 && candidate.detail && !candidate.detail.is_cash);

  const counterpartAmount = candidates.reduce((sum, candidate) => sum + candidate.amount, 0);
  const allocatable = Math.min(roundReportMoney(amount), roundReportMoney(counterpartAmount));
  if (allocatable <= 0.005) return 0;

  let remaining = allocatable;
  for (let index = 0; index < candidates.length && remaining > 0.005; index += 1) {
    const candidate = candidates[index];
    const allocated = index === candidates.length - 1
      ? remaining
      : Math.min(remaining, roundReportMoney(allocatable * candidate.amount / counterpartAmount));
    remaining = roundReportMoney(remaining - allocated);
    addFlow(activityStates, candidate.detail, direction === "inflow" ? allocated : -allocated);
  }
  return roundReportMoney(allocatable);
}

function addJournalCashFlows(activityStates, entry, coaContext) {
  const lines = entry.lines || [];
  const cashLines = lines.filter((line) => isCashAccount(coaContext.accountMap.get(idOf(line.accountId))));
  if (!cashLines.length) return;
  const otherLines = lines.filter((line) => !isCashAccount(coaContext.accountMap.get(idOf(line.accountId))));
  const grossInflow = roundReportMoney(cashLines.reduce((sum, line) => sum + Math.max(Number(line.debit || 0) - Number(line.credit || 0), 0), 0));
  const grossOutflow = roundReportMoney(cashLines.reduce((sum, line) => sum + Math.max(Number(line.credit || 0) - Number(line.debit || 0), 0), 0));

  if (!otherLines.length && Math.abs(grossInflow - grossOutflow) < 0.005) return;

  const allocatedInflow = allocateJournalDirection(activityStates, grossInflow, otherLines, "inflow", coaContext);
  const allocatedOutflow = allocateJournalDirection(activityStates, grossOutflow, otherLines, "outflow", coaContext);
  const unallocatedInflow = roundReportMoney(grossInflow - allocatedInflow);
  const unallocatedOutflow = roundReportMoney(grossOutflow - allocatedOutflow);
  if (unallocatedInflow > 0.005) addUnallocatedFlow(activityStates, unallocatedInflow, "Other journal cash inflow");
  if (unallocatedOutflow > 0.005) addUnallocatedFlow(activityStates, -unallocatedOutflow, "Other journal cash outflow");
}

function serializeActivity(activity) {
  const grouped = [...activity.groupedRows.values()]
    .map((group) => ({
      submenu_id: group.submenu_id,
      submenu_name: group.submenu_name,
      accounts: [...group.accounts.values()]
        .sort((left, right) => String(left.account_code || "").localeCompare(String(right.account_code || ""))
          || left.account_name.localeCompare(right.account_name)),
      inflow: roundReportMoney([...group.accounts.values()].reduce((sum, account) => sum + account.inflow, 0)),
      outflow: roundReportMoney([...group.accounts.values()].reduce((sum, account) => sum + account.outflow, 0)),
      total: roundReportMoney([...group.accounts.values()].reduce((sum, account) => sum + account.total, 0)),
    }))
    .sort((left, right) => left.submenu_name.localeCompare(right.submenu_name));
  const inflow = roundReportMoney(activity.inflow);
  const outflow = roundReportMoney(activity.outflow);
  return { key: activity.key, label: activity.label, inflow, outflow, total: roundReportMoney(inflow - outflow), grouped };
}

export function buildCashFlowData(startDate, endDate, coaContext, transactionsContext) {
  const cashSnapshots = getCashAccountSnapshots(endDate, startDate, coaContext, transactionsContext);
  const activityStates = new Map(ACTIVITY_DEFINITIONS.map((definition) => [definition.key, makeActivityState(definition)]));
  const splitMismatches = [];

  for (const transaction of transactionsContext.transactions || []) {
    const transactionDate = isValidDate(transaction.transactionDate);
    if (!transactionDate || transactionDate < startDate || transactionDate > endDate) continue;
    const cashAccount = coaContext.accountMap.get(idOf(transaction.accountId));
    if (!isCashAccount(cashAccount)) continue;
    const signedAmount = cashFlowMovement(transaction.transactionType, transaction.amount);
    const postings = transaction.isSplit
      ? transactionsContext.splitsByTransactionId.get(idOf(transaction._id)) || []
      : [transaction];
    if (transaction.isSplit) {
      const splitTotal = roundReportMoney(postings.reduce((sum, posting) => sum + amountOf(posting.amount), 0));
      const parentAmount = roundReportMoney(amountOf(transaction.amount));
      if (Math.abs(splitTotal - parentAmount) >= 0.01) {
        splitMismatches.push({
          date: transactionDate.toISOString().slice(0, 10),
          description: transaction.description || "Split transaction",
          transaction_amount: parentAmount,
          split_amount: splitTotal,
          difference: roundReportMoney(parentAmount - splitTotal),
        });
      }
    }
    addAllocatedPostings(activityStates, signedAmount, postings, coaContext, "Other transaction cash flow");
  }

  for (const entry of transactionsContext.journalEntries || []) {
    const entryDate = isValidDate(entry.transactionDate);
    if (!entryDate || entryDate < startDate || entryDate > endDate) continue;
    addJournalCashFlows(activityStates, entry, coaContext);
  }

  let activities = ACTIVITY_DEFINITIONS.map((definition) => serializeActivity(activityStates.get(definition.key)));
  let activityNet = roundReportMoney(activities.reduce((sum, activity) => sum + activity.total, 0));
  const netCashChange = roundReportMoney(cashSnapshots.endingBalance - cashSnapshots.startingBalance);
  const reconciliation = roundReportMoney(netCashChange - activityNet);
  if (Math.abs(reconciliation) >= 0.005) {
    const state = activityStates.get("operating");
    addUnallocatedFlow(state, reconciliation, "Other cash movements — reconciliation");
    activities = ACTIVITY_DEFINITIONS.map((definition) => serializeActivity(activityStates.get(definition.key)));
    activityNet = roundReportMoney(activities.reduce((sum, activity) => sum + activity.total, 0));
  }

  const grossCashInflow = roundReportMoney(activities.reduce((sum, activity) => sum + activity.inflow, 0));
  const grossCashOutflow = roundReportMoney(activities.reduce((sum, activity) => sum + activity.outflow, 0));
  return {
    starting_balance: cashSnapshots.startingBalance,
    gross_cash_inflow: grossCashInflow,
    gross_cash_outflow: grossCashOutflow,
    net_cash_change: netCashChange,
    ending_balance: cashSnapshots.endingBalance,
    cash_accounts: cashSnapshots.accounts,
    activities,
    reconciliation_difference: roundReportMoney(netCashChange - activityNet),
    data_quality: {
      split_mismatch_count: splitMismatches.length,
      split_mismatches: splitMismatches,
    },
  };
}
