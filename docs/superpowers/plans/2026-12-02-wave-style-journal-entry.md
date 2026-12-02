# Wave-style Journal Entry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add a balanced multi-line Journal Entry workflow to Koperasi SAMIT Transactions and make every journal line flow through the ledger, statements, COA balances, and bank reconciliation.

**Architecture:** Store each entry as one Mongoose document with account posting lines, validate it on the server, and expose separate Journal Entry APIs. Merge those entries into the existing transaction list as clearly typed rows; consume their lines in the existing accounting report builders using the normal-balance helpers from the Account Transactions plan. Extend reconciliation items to reference either a legacy transaction or a Journal Entry line while preserving all existing records.

**Tech Stack:** Node.js ES modules, Express 4, Mongoose 8, React 18, React Router 7, Vite, MongoDB 7.

## Global Constraints

- A Journal Entry has two or more valid account lines and total Debit must equal total Credit to the cent.
- Assets and Expenses increase on Debit; Liabilities, Equity, and Income increase on Credit.
- The Transactions page has one summary row per Journal Entry; account reports show its individual lines.
- Journal Entry lines may post to Cash/Bank and must be matchable in reconciliation.
- Existing `AccountingTransaction`, `TransactionSplit`, and `BankReconciliationItem.transactionId` records remain readable without backfill.
- Persist the header and lines in one `JournalEntry` MongoDB document; do not add SQL or a manual production DB mutation.
- Do not add or run automated tests in this implementation; use syntax checks, client builds, and manual local verification.
- Do not modify the existing unrelated `server/src/controllers/member/danaDarurat.controller.js` change.
- Implement this after `2026-12-02-account-transactions-normal-balance.md`, because both plans change report calculations and the Journal Entry plan consumes the normal-balance helpers introduced there.

---

## File map

- Create `server/src/models/journalEntry.model.js`: atomic entry header and line schema.
- Create `server/src/services/journalEntry.service.js`: validation, CRUD, and reconciliation-aware update/delete rules.
- Create `server/src/controllers/admin/journalEntry.controller.js` and `server/src/routes/journalEntry.routes.js`: authenticated API endpoints.
- Modify `server/src/routes/admin.routes.js`: mount the new routes behind `verifyToken`.
- Modify `server/src/controllers/admin/transaction.controller.js`: combine journal summaries with ordinary rows using the existing filters, global sort, and pagination.
- Modify `server/src/models/bankReconciliationItem.model.js` and `server/src/controllers/admin/reconciliation.controller.js`: keep legacy items and support journal line items.
- Modify `server/src/controllers/admin/reports.controller.js`: include journal lines in Account Transactions, Profit & Loss, Balance Sheet, retained earnings, and Account Transactions CSV.
- Modify `server/src/controllers/admin/coa.controller.js` and `server/src/utils/accountingReportMath.js`: include journals in COA account/submenu balance snapshots.
- Create `client/src/pages/accounting/JournalEntryForm.jsx` and `client/src/pages/accounting/JournalEntryForm.css`: create/edit form and balanced total summary.
- Modify `client/src/routes/index.jsx`, `client/src/api/accountingApi.jsx`, and `client/src/pages/accounting/Transactions.jsx`: routes, API methods, Add menu, list rows, details, and actions.
- Modify `client/src/utils/accountingReportLinks.js`: retain unambiguous report links for journal line highlights.

### Task 1: Add the atomic Journal Entry model and service

**Files:**
- Create: `server/src/models/journalEntry.model.js`
- Create: `server/src/services/journalEntry.service.js`
- Read: `server/src/models/bankReconciliationItem.model.js`
- Read: `server/src/models/bankReconciliation.model.js`
- Read: `server/src/models/coaAccount.model.js`

**Interfaces:**
- Produces `createJournalEntry(input)`, `getJournalEntry(id)`, `updateJournalEntry(id, input)`, and `deleteJournalEntry(id)` service functions.
- `JournalEntry` document fields: `transactionDate`, `description`, `notes`, `lines[]`, `createdAt`, and `updatedAt`.
- Each line stores `_id`, `accountId`, `description`, `debit`, and `credit`.
- API payload for create/update:

```json
{
  "transactionDate": "2026-12-02",
  "description": "Opening adjustment",
  "notes": "Optional note",
  "lines": [
    { "accountId": "<coa-account-id>", "description": "Cash", "debit": 100000, "credit": 0 },
    { "accountId": "<coa-account-id>", "description": "Capital", "debit": 0, "credit": 100000 }
  ]
}
```

- [ ] Define a Mongoose subdocument schema with `accountId` referencing `CoaAccount`, amount defaults of zero, non-negative amount validation, and line description trimmed to 255 characters. Set header description required and trimmed; notes default to an empty string.
- [ ] Add indexes for `transactionDate` and `lines.accountId`.
- [ ] In the service, normalize each amount to a cent using integer cents before comparing totals. Reject fewer than two lines, duplicate empty line objects, invalid ObjectIds, inactive/missing accounts, negative amounts, a line with both sides positive, a line with neither side positive, and debit/credit totals that differ.
- [ ] Keep journal creation as one `JournalEntry.create()` operation after all validation so header and lines cannot be partially saved.
- [ ] Before update or delete, query reconciliation references by `journalEntryId`. Reject the mutation if any referenced line belongs to a completed reconciliation.
- [ ] For updates affecting an in-progress reconciliation, refresh its line references after saving: keep only lines still posted to the reconciled Cash/Bank account and dated on or before statement end; remove deleted or moved lines; clear `isMatched` and `matchedAt` when a referenced line's date, account, debit, or credit changes; add newly eligible lines; then recalculate each reconciliation's matched balance and difference.
- [ ] For delete, remove Journal Entry references from in-progress reconciliations and recalculate their difference before deleting the single entry document.
- [ ] Run `node --check src/services/journalEntry.service.js` and `node --check src/models/journalEntry.model.js` from `server`.

**Expected:** both parser checks exit 0; the service validates a fully prepared object before writing one document and never changes completed reconciliations.

### Task 2: Expose authenticated Journal Entry API

**Files:**
- Create: `server/src/controllers/admin/journalEntry.controller.js`
- Create: `server/src/routes/journalEntry.routes.js`
- Modify: `server/src/routes/admin.routes.js`
- Modify: `client/src/api/accountingApi.jsx`

**Interfaces:**
- `GET /api/admin/journal-entries/:id` returns `{ success, data }` with populated account names/codes.
- `POST /api/admin/journal-entries` returns HTTP 201 and `{ success, data }`.
- `PUT /api/admin/journal-entries/:id` returns `{ success, data }`.
- `DELETE /api/admin/journal-entries/:id` returns `{ success, message }`.
- Client exports `getJournalEntry(id)`, `createJournalEntry(data)`, `updateJournalEntry(id, data)`, and `deleteJournalEntry(id)`.

- [ ] Add four handlers that call the Task 1 service functions and serialize validation errors as HTTP 400, missing entries as 404, completed-reconciliation locks as HTTP 409, and unexpected errors as HTTP 500.
- [ ] Register `journalEntryRoutes` with `router.use("/journal-entries", verifyToken, journalEntryRoutes)` in `server/src/routes/admin.routes.js`.
- [ ] Use route order `GET /:id`, `POST /`, `PUT /:id`, `DELETE /:id`; the collection is separate from `/transactions` so legacy transaction handlers keep their current paths.
- [ ] Add the four client API methods beside the existing transaction API methods. Reuse the existing authenticated `api` instance.
- [ ] Run `node --check` on the controller, routes, and `admin.routes.js`.

**Expected:** every endpoint is behind existing admin token middleware, requests use the specified payload, and parser checks exit 0.

### Task 3: Build the create/edit Journal Entry page

**Files:**
- Create: `client/src/pages/accounting/JournalEntryForm.jsx`
- Create: `client/src/pages/accounting/JournalEntryForm.css`
- Modify: `client/src/routes/index.jsx`
- Modify: `client/src/api/accountingApi.jsx`

**Interfaces:**
- Route `/accounting/journal-entry/create` opens a blank form.
- Route `/accounting/journal-entry/:id/edit` loads and edits one entry.
- The page loads active account options from `getAllCategories()` and keeps only rows with `type === "account"`.
- Successful save navigates to `/akuntansi/transaksi?highlight=journal:<id>`.

- [ ] Add `JournalEntryForm` to the existing protected `MainLayout` routes at `/accounting/journal-entry/create` and `/accounting/journal-entry/:id/edit`.
- [ ] Render date, description, notes, and a responsive line table with account, line description, debit, credit, add-line, and remove-line controls.
- [ ] Keep at least two rows; allow a row to save only if it selects an account, has a positive amount on exactly one side, and total debit equals total credit in integer cents.
- [ ] Format displayed amounts with Indonesian thousands separators while keeping cents numeric in React state; use an accessible text input with `inputMode="decimal"` so users can type large amounts on mobile.
- [ ] Show Total Debit, Total Credit, Difference, and a clear balanced/unbalanced state. Disable Save while invalid or while the API request is pending.
- [ ] In edit mode, load `getJournalEntry(id)`, populate its header and lines, and preserve each line `_id` in the update request so reconciliation references can track lines.
- [ ] On API validation or lock errors, show the server message without clearing the user's form.
- [ ] Run `npm run build` in `client`.

**Expected:** the client build succeeds; manually open both routes, create a balanced sample journal using local/dev data, verify an unbalanced form cannot submit, and reload edit route to confirm persisted data loads.

### Task 4: Merge Journal Entries into Transactions

**Files:**
- Modify: `server/src/controllers/admin/transaction.controller.js`
- Modify: `server/src/routes/transaction.routes.js`
- Modify: `client/src/pages/accounting/Transactions.jsx`
- Modify: `client/src/utils/accountingReportLinks.js`

**Interfaces:**
- Existing `GET /api/admin/transactions` remains backward compatible and returns ordinary transactions in the same fields.
- Each journal list row includes `entryType: "journal_entry"`, a stable `rowKey: "journal:<id>"`, `journalEntryId`, `transactionDate`, `description`, `amount` (total debits), `accountId: null`, `categoryName: "Journal Entry"`, `journalLines`, and `runningBalance: null`.
- `highlight=journal:<id>` selects the right row without colliding with an ObjectId from `AccountingTransaction`.

- [ ] Build a Journal Entry list query from existing request params: date range, description search, account filter (`lines.accountId`), category filter (only account/submenu/master membership that contains a selected line account), amount range against total debit, and sort.
- [ ] Journal rows do not match Deposit/Withdrawal filters or reviewed-only filters; add `filter type=Journal Entry` support if the current type filter is active. Contact-filtered searches exclude journal rows because Journal Entry has no contact field.
- [ ] Fetch each source's first `offset + pageSize` sorted records, merge by transaction date, created time, and stable typed row key, then slice the combined page. For `limit=all`, fetch all filtered records from both sources. Return the sum of source counts in existing pagination metadata.
- [ ] Continue populating ordinary transactions and their splits unchanged. Populate journal line account names and codes in a batched query and serialize the row shape above.
- [ ] Add a Journal Entry choice to the existing Add transaction dropdown and navigate to `/accounting/journal-entry/create`; remove the broken “Add journal entry” button inside the regular transaction form.
- [ ] Render a Journal Entry marker, summary debit amount, and “Multiple accounts” in the account cell. Keep the running-balance cell empty on the summary row.
- [ ] Make the list's View action open a detail modal with each line's account, description, debit, and credit; make Edit navigate to the edit route; make Delete call `deleteJournalEntry`, show the response, then refresh the list and reconciliation data.
- [ ] Keep reviewed toggle disabled for journal rows, matching the existing intended Journal Entry behavior.
- [ ] Update report row links/highlight parsing to preserve the `journal:` row key.
- [ ] Run `node --check src/controllers/admin/transaction.controller.js`, `node --check src/routes/transaction.routes.js`, and `npm run build` in `client`.

**Expected:** pagination totals and rows are globally sorted across both collections; ordinary transaction search/edit/delete keeps working; a journal line linked from Account Transactions highlights its one summary row.

### Task 5: Add Journal Entry lines to accounting reports and COA balances

**Files:**
- Modify: `server/src/controllers/admin/reports.controller.js`
- Modify: `server/src/controllers/admin/coa.controller.js`
- Modify: `server/src/utils/accountingReportMath.js`
- Modify: `client/src/pages/accounting/Transactions.jsx`

**Interfaces:**
- `loadTransactionsContext(endDate)` additionally returns `journalEntries` containing all entries through `endDate` with populated lines.
- Account Transactions emits one posting row per journal line with `journalEntryId`, `journalLineId`, account line description, actual debit/credit values, and normal-side running balance.
- Existing normal-side helpers from `account-transactions-normal-balance.md` are the source for journal line balance movement.

- [ ] Load JournalEntry documents with `transactionDate <= endDate` alongside existing transaction/split queries. Do not change any existing transaction selection or split mapping.
- [ ] In Account Transactions, append each matching journal line to its target account ledger. Use debit and credit as posted; add pre-period lines to starting balance and in-period lines to date/created/id ordered movement. For links, serialize `transaction_id: "journal:<entryId>"`, `journal_entry_id`, and `journal_line_id`.
- [ ] In Profit & Loss, add each line for Income/Expenses accounts in its period with positive income/expense movement when it increases that account's normal balance. Honor COGS submenu filters and comparison periods.
- [ ] In Balance Sheet, apply each line through the as-of date to Assets, Liabilities, and Equity balances. For cash-account lines, Debit increases and Credit decreases; for non-cash accounts use `normalBalanceMovement`. Include journal-created Income/Expense through net profit / retained earnings exactly once.
- [ ] Do not add journal lines to direct master/submenu category postings because the approved Journal Entry form selects leaf COA accounts only.
- [ ] In `loadCoaBalanceSnapshot`, query JournalEntry documents containing selected account IDs and add each account line using `normalBalanceMovement`; include each journal header once in `transactionCount` for each account it changes.
- [ ] Ensure Chart of Accounts account detail, submenu totals, and Balance Sheet P&L checks use the updated snapshot without reading the stale `CoaAccount.balance` field as the primary value.
- [ ] Export Account Transactions rows with the actual journal line Debit/Credit, typed journal reference, normal balance sign, and descriptions.
- [ ] Run `node --check` on `reports.controller.js`, `coa.controller.js`, and `accountingReportMath.js`; run `npm run build` in `client`.

**Expected:** manual comparison of a debit-normal account and a credit-normal account shows journal lines in correct posting columns and normal-side balances; Balance Sheet and Profit & Loss include the same journal without double-counting; CSV matches the visible report.

### Task 6: Make Journal Entry Cash/Bank lines reconcilable

**Files:**
- Modify: `server/src/models/bankReconciliationItem.model.js`
- Modify: `server/src/controllers/admin/reconciliation.controller.js`
- Modify: `client/src/pages/accounting/Reconciliation.jsx`
- Modify: `client/src/api/accountingApi.jsx`
- Modify: `server/src/services/journalEntry.service.js`

**Interfaces:**
- Legacy items continue using `transactionId`.
- Journal items use `journalEntryId` plus `journalLineId`; each item must reference exactly one legacy transaction or one journal line.
- Toggle API accepts either `{ reconciliationId, transactionId }` or `{ reconciliationId, journalEntryId, journalLineId }`.
- Returned journal reconciliation rows include `entryType`, `journalEntryId`, `journalLineId`, posting direction, amount, description, and the same matching fields used by existing rows.

- [ ] Make `transactionId` optional in the Mongoose schema and add optional `journalEntryId` and `journalLineId` references. Validate that a document uses exactly one source form. Add sparse/partial indexes that prevent the same transaction or journal line being attached twice to one reconciliation without invalidating existing documents.
- [ ] When starting a reconciliation, add ordinary transactions as before, then add each eligible Journal Entry line for that Cash/Bank account with `transactionDate <= statementEndDate`. Exclude lines already matched in a completed reconciliation.
- [ ] Refactor `calculateMatchedBalance` to sum Deposit as positive, Withdrawal as negative, Journal Entry Debit as positive, and Journal Entry Credit as negative; add the reconciliation's starting balance once.
- [ ] In `processReconciliation`, resolve both references in batches, remove only orphaned source records, and serialize all items with a typed source identity. Keep existing transaction rows byte-for-byte compatible where possible.
- [ ] Update toggle-match lookup to use the selected source key; recalculate matched balance and difference through the shared calculation.
- [ ] Update `viewReconciliation`, `removeItems`, delete cleanup, and reconciliation refresh paths to use typed IDs; never treat a journal line id as an AccountingTransaction id.
- [ ] Render journal line description, direction, and amount in the existing reconciliation list. Send the three journal reference keys when the user matches/unmatches a Journal Entry row.
- [ ] Ensure service edits refresh only active reconciliations, clear changed-line matches, and block any edit/delete that affects a completed reconciliation.
- [ ] Run `node --check` on `bankReconciliationItem.model.js`, `reconciliation.controller.js`, and `journalEntry.service.js`; run `npm run build` in `client`.

**Expected:** manually start a local reconciliation on a test Cash/Bank account, verify a Journal Entry debit raises matched balance and a credit lowers it, toggle each match, and confirm the difference recalculates; confirm a completed reconciliation prevents a linked entry from changing.

## Final review

- Check the five category normal-balance rules and the cent-level balancing rule against the approved spec.
- Search all API response paths so every Journal Entry is tagged with a typed ID and existing AccountingTransaction IDs retain their meaning.
- Confirm all reports use each Journal Entry line exactly once.
- Confirm bank reconciliation never double-counts a journal line and existing `transactionId` items still load.
- Build the server parser and client bundle; manually inspect the transaction list, create/edit/detail form, each relevant report, and active reconciliation.
- Leave production data untouched; normal deployment is a separate explicitly requested step.
