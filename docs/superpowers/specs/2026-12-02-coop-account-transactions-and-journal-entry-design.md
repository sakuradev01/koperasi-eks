# Account Transactions normal balance and Journal Entry

**Date:** 2026-12-02
**Status:** Design approved by user; implementation plans are ready for review
**Application:** Koperasi SAMIT (`koperasi-eks`, MERN/MongoDB)

## Goal

Make the Account Transactions report display balances according to each account's normal balance, and provide a complete Journal Entry flow from the Transactions page. Journal entries must affect the general ledger, financial statements, account balances, and bank reconciliation consistently.

## Findings from the current application

- The app uses MongoDB and Mongoose. Existing accounting transactions are stored in `AccountingTransaction`; split categories are stored in `TransactionSplit`.
- The current Account Transactions report classifies transaction Debit and Credit columns by posting side. Its running balance is always `Debit - Credit`, which makes normal credit balances negative.
- The normal-balance defaults supplied by the user are:

  | Account category | Normal balance | Increase | Decrease |
  | --- | --- | --- | --- |
  | Assets | Debit | Debit | Credit |
  | Liabilities | Credit | Credit | Debit |
  | Equity / Capital | Credit | Credit | Debit |
  | Income | Credit | Credit | Debit |
  | Expenses | Debit | Debit | Credit |

- The Transactions page has an “Add journal entry” control inside its ordinary transaction form. It opens `/accounting/journal-entry/create`, which has no client route. The server has no Journal Entry model or API, and the production database contains no transactions with an `entryType` field.
- The current bank reconciliation stores references to `AccountingTransaction` only. It cannot include or match a line from a Journal Entry.
- Read-only production inspection found 1,173 `AccountingTransaction` documents, 856 `TransactionSplit` documents, and 48 COA accounts. The debit-net sign makes the normal credit balances of 9 Income accounts, 6 Liabilities accounts, and 1 Equity account appear negative in Account Transactions.
- Production UI inspection reached the report route but the browser session had no API token, so the report itself could not load there. No production records were modified.

## User experience

### Transactions menu

- Provide an Add menu on the Transactions page with two choices: **Transaction** and **Journal Entry**, following Wave's Transactions flow.
- Keep ordinary transaction entry on its current path.
- Open a dedicated Journal Entry form at the existing intended URL `/accounting/journal-entry/create`; add a matching edit route.
- Remove the dead Journal Entry control from the ordinary transaction form.

### Journal Entry form

- Header fields: date, description, optional note.
- Line fields: account, optional line description, debit amount, credit amount.
- Allow two or more lines. The operator can add or remove lines.
- A line must have an account and a positive amount on exactly one side (Debit or Credit).
- Show total debits, total credits, and their difference while editing.
- Enable save only when the entry is valid and total debits equal total credits to the cent.
- Server validation is authoritative and rejects unbalanced or malformed submissions.

### Transactions list

- Show each Journal Entry as one row with its date, description, total debit (equal to total credit), and a “Journal Entry” marker.
- Provide View, Edit, and Delete actions. View shows every line with its account, description, debit, and credit.
- Journal Entry rows can be searched and included in date/account filters. An account filter includes entries that contain a line for that account.
- A multi-account Journal Entry has no single running-balance value on the summary row; account-level running balances are shown in Account Transactions.

## Storage design

Create a `JournalEntry` Mongoose model and MongoDB collection. Store a header and its lines in one document so a balanced entry is saved atomically:

```text
JournalEntry
  transactionDate: Date
  description: String
  notes: String
  lines: [
    {
      accountId: ObjectId -> CoaAccount
      description: String
      debit: Number
      credit: Number
    }
  ]
  timestamps
```

Mongoose subdocument IDs identify individual lines for bank reconciliation. Add an index on `transactionDate` and `lines.accountId` as supported by the chosen MongoDB index definition. The collection is created by Mongoose when the first entry is saved; no SQL migration or manual production database write is part of implementation.

## Ledger and report rules

1. Preserve the existing Debit and Credit columns as the actual journal posting sides.
2. For starting, running, and ending balance, use the account's normal side:
   - Debit-normal account: `debits - credits`.
   - Credit-normal account: `credits - debits`.
3. A positive balance means the account has a balance on its normal side. A negative balance means the balance is on its abnormal side.
4. Apply the same rule to the Balance Change row and CSV export. Show a normal-side label (Debit or Credit) with each account so the sign is understandable.
5. Add Journal Entry lines to the common accounting data used by:
   - Account Transactions and its CSV export;
   - Chart of Accounts balance snapshots;
   - Balance Sheet;
   - Profit & Loss;
   - transaction-list search, filters, sorting, and pagination.
6. Keep reports date-aware. A journal line before a report's start date contributes to Starting Balance; a line inside the period contributes to totals and running balance.
7. Use the five normal-balance defaults in the table above. This release does not add a per-account override; no contra-account labels were found in the inspected production COA.

## Bank reconciliation

Journal Entry lines can post to Cash/Bank accounts, as requested. The selected bank account's Journal Entry lines must appear as matchable items in reconciliation.

- Extend reconciliation-item references to support either an existing `AccountingTransaction` or a Journal Entry line (`journalEntryId` plus `journalLineId`). Existing transaction references remain valid.
- When starting or refreshing an in-progress reconciliation, include un-reconciled Journal Entry lines for its bank account up to the statement end date.
- For a Cash/Bank account, a Debit line increases the bank balance and a Credit line decreases it. Reconciliation totals use that signed movement.
- View, matching, completion, and deletion flows resolve either source type and avoid counting a Journal Entry line more than once.
- Editing a matched line in an in-progress reconciliation clears its match and recalculates the difference. Editing or deleting a line used by a completed reconciliation is blocked so completed statements remain consistent.

## API and access

- Add authenticated admin endpoints for create, read, update, and delete of Journal Entries.
- Validate account IDs against active COA accounts; validate line count, amount format, exclusive debit/credit side, and balanced totals on the server.
- Updates and deletes refresh the affected account balances, transaction-list running balances, and any in-progress reconciliation totals.
- The API returns line details in a stable shape used by the Journal Entry form and transaction list.

## Acceptance criteria

1. Asset and Expense balances increase on Debit; Liability, Equity, and Income balances increase on Credit.
2. Starting, per-row running, ending, and Balance Change values show positive values for normal balances and negative values for abnormal balances; page and CSV agree.
3. A balanced Journal Entry with at least two lines saves once and appears as one row in Transactions.
4. An unbalanced entry, a line with both Debit and Credit, a line with neither side, an invalid account, or fewer than two lines is rejected by the server.
5. Viewing and editing a Journal Entry preserves all line-level account and amount values. Delete removes the entry from list, reports, account balances, and active reconciliation items.
6. Journal Entry lines appear in every applicable report and affect starting balances for later report periods.
7. Cash/Bank Journal Entry lines can be matched once in bank reconciliation and affect matched balance using Debit-positive / Credit-negative movement.
8. Existing transactions, transaction splits, and completed reconciliations continue to load with their current IDs and data.

## Reference behavior

Wave's official guide describes a Journal Entry with a date and description, account lines with debit and credit amounts, and saving only when the entry balances. It is available from the Transactions page and appears as a transaction there: [Record a journal transaction](https://support.waveapps.com/hc/en-us/articles/360039436812-Record-a-journal-transaction), [Overview of the Transactions page](https://support.waveapps.com/hc/en-us/articles/208621646-Overview-of-the-Transactions-page).

## Out of scope

- Editing historical production records directly in MongoDB.
- Adding an audit-history feature for Journal Entry edits.
- Adding account-level normal-balance overrides for contra accounts.
- Changing member, savings, loan, invoice, or expense behavior.
