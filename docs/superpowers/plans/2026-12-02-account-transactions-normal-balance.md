# Account Transactions Normal Balance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Display each account's starting, running, ending, and changed balances using its debit-normal or credit-normal side in Account Transactions and its CSV export.

**Architecture:** Keep transaction Debit/Credit columns as actual journal postings. Add pure accounting helpers that convert those postings to normal-side balances, then use the same helpers in the report builder and CSV. Display the normal side beside the account name so positive and negative values have a clear meaning.

**Tech Stack:** Node.js ES modules, Express report controller, React 18, Vite, CSS.

## Global Constraints

- Assets and Expenses have normal Debit balances; Liabilities, Equity, and Income have normal Credit balances.
- Preserve actual Debit and Credit posting columns.
- Starting, running, ending, Balance Change, and CSV values use the account's normal side.
- No account-level contra-balance override is added in this change.
- Do not modify the existing unrelated `server/src/controllers/member/danaDarurat.controller.js` change.

---

## File map

- `server/src/utils/accountingReportMath.js`: pure normal-side helpers shared by report calculations.
- `server/src/controllers/admin/reports.controller.js`: starting/running/ending balances and CSV values.
- `client/src/pages/accounting/reports/AccountTransactions.jsx`: visible normal-side label and correct Balance Change columns.
- `client/src/pages/accounting/reports/account-transactions.css`: small label style if needed.

### Task 1: Add normal-side accounting helpers

**Files:**
- Modify: `server/src/utils/accountingReportMath.js`

**Interfaces:**
- Consumes: `roundReportMoney(value)` already defined in this module.
- Produces: `getNormalBalanceSide(masterName)`, `normalBalanceFromDebitNet(masterName, debitNet)`, `normalBalanceMovement(masterName, debit, credit)`, and `normalBalanceChangeEntries(masterName, change)`.

- [ ] Add these exports below `roundReportMoney`:

```js
export function getNormalBalanceSide(masterName) {
  return ["Liabilities", "Equity", "Income"].includes(masterName)
    ? "credit"
    : "debit";
}

export function normalBalanceFromDebitNet(masterName, debitNet) {
  const value = Number(debitNet || 0);
  return roundReportMoney(
    getNormalBalanceSide(masterName) === "credit" ? -value : value,
  );
}

export function normalBalanceMovement(masterName, debit, credit) {
  const debitAmount = Number(debit || 0);
  const creditAmount = Number(credit || 0);
  return roundReportMoney(
    getNormalBalanceSide(masterName) === "credit"
      ? creditAmount - debitAmount
      : debitAmount - creditAmount,
  );
}

export function normalBalanceChangeEntries(masterName, change) {
  const amount = roundReportMoney(Number(change || 0));
  const increase = Math.max(amount, 0);
  const decrease = Math.max(-amount, 0);

  return getNormalBalanceSide(masterName) === "credit"
    ? { debit: decrease, credit: increase }
    : { debit: increase, credit: decrease };
}
```

- [ ] Run the JavaScript parser check from the `server` directory:

```bash
node --check src/utils/accountingReportMath.js
```

**Expected:** the command exits with status 0 and prints no syntax error.

### Task 2: Apply normal balances to report rows and CSV

**Files:**
- Modify: `server/src/controllers/admin/reports.controller.js`

**Interfaces:**
- Consumes: the four helpers from Task 1.
- Produces: `normal_balance`, normal-side `starting_balance`, `balance` on each row, `ending_balance`, and `balance_change_debit`/`balance_change_credit` in each Account Transactions account payload.

- [ ] Import the helper exports alongside the existing accounting math imports:

```js
import {
  categoryBalanceMovement,
  cashFlowMovement,
  getNormalBalanceSide,
  hasSplitAmountMismatch,
  maxReportDate,
  normalBalanceChangeEntries,
  normalBalanceFromDebitNet,
  normalBalanceMovement,
  profitLossMovement,
  resolveBalanceSheetAsOfDate,
  resolveProfitLossPeriod,
  roundReportMoney,
} from "../../utils/accountingReportMath.js";
```

- [ ] In `buildAccountTransactionsData`, keep the existing `starting_balance` accumulation as the debit-net amount until all pre-period transactions have been added. Before initializing the running object, normalize it and set the side:

```js
ledger.starting_balance = normalBalanceFromDebitNet(
  ledger.master_name,
  ledger.starting_balance,
);
ledger.normal_balance = getNormalBalanceSide(ledger.master_name);

const running = {
  balance: ledger.starting_balance,
  totalDebit: 0,
  totalCredit: 0,
};
```

- [ ] Keep each row's `debit` and `credit` values untouched. Replace the running balance update with:

```js
running.balance += normalBalanceMovement(
  ledger.master_name,
  row.debit,
  row.credit,
);
row.balance = roundReportMoney(running.balance);
```

- [ ] After setting `ending_balance`, compute the Balance Change posting sides and include them in the returned account object:

```js
ledger.ending_balance = roundReportMoney(running.balance);
const balanceChange = roundReportMoney(
  ledger.ending_balance - ledger.starting_balance,
);
const changeEntries = normalBalanceChangeEntries(
  ledger.master_name,
  balanceChange,
);
ledger.balance_change_debit = changeEntries.debit;
ledger.balance_change_credit = changeEntries.credit;
ledger.normal_balance = getNormalBalanceSide(ledger.master_name);
```

- [ ] In `buildAccountTransactionsCsvRows`, add a `Normal balance: Debit` or `Normal balance: Credit` row after the account path. Write `balance_change_debit` and `balance_change_credit` into their respective CSV columns instead of putting every change in Debit.
- [ ] Keep `total_debit` and `total_credit` as actual posting totals.

**Verification:** inspect a credit-normal Income, Liability, and Equity row: credit increases the displayed balance, debit decreases it; inspect an Asset and Expense row: debit increases the displayed balance, credit decreases it. The CSV must use the same signs and Balance Change side as the API payload.

### Task 3: Explain the normal side in the report UI

**Files:**
- Modify: `client/src/pages/accounting/reports/AccountTransactions.jsx`
- Modify: `client/src/pages/accounting/reports/account-transactions.css`

**Interfaces:**
- Consumes: `account.normal_balance`, `account.balance_change_debit`, and `account.balance_change_credit` from Task 2.
- Produces: a visible normal-side label and a Balance Change row populated on the correct side.

- [ ] Under each account path, render this label:

```jsx
<p className="at-normal-balance">
  Normal balance: {account.normal_balance === "credit" ? "Credit" : "Debit"}
</p>
```

- [ ] In the Balance Change row, render `balance_change_debit` in Debit and `balance_change_credit` in Credit. Leave the other cell empty when the amount is zero.
- [ ] Add a compact muted style for `.at-normal-balance` in `account-transactions.css`; retain the current positive/negative colors for normal and abnormal balances.

**Verification:** run `npm run build` from `client`. Manually inspect one credit-normal and one debit-normal account in the report and its CSV; confirm the displayed normal-side labels, running balances, ending balance, and Balance Change columns agree.

## Completion review

- Confirm the five category mappings exactly match the approved spec.
- Confirm no Journal Entry storage or transaction-side posting behavior is changed by this plan.
- Confirm only the four files in the file map changed.
