# RIPL Master and Member Reacceptance — Koperasi Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add versioned RIPL management, auditable per-member re-sign requests in Master Anggota, and Koperasi API enforcement for pending RIPL acceptance.

**Architecture:** Use three Mongo/Mongoose collections for RIPL versions, member requirements, and append-only acceptance receipts. Admin APIs use the existing JWT and feature-permission pattern; member APIs check the pending requirement before returning or changing savings data. The React admin adds RIPL Master and per-member/bulk actions while preserving existing membership and savings fields.

**Tech Stack:** Node.js ES modules, Express, MongoDB/Mongoose, React, React Router, Vite, existing admin/member JWT middleware.

## Global Constraints

- Keep invoice TOS routes and `Tos` collection separate from savings RIPL.
- Admin bypasses operator permission; operators need `riplMaster` CRUD permission.
- Activating a RIPL never marks new members; only members already explicitly selected keep a pending requirement, which is advanced to the newly active version with an audit entry.
- Keep legacy `Member.ripl*` fields read-only in ordinary admin edits; update them only after a new acceptance succeeds.
- Acceptance history is append-only; do not rewrite balances, registration state, member status, or prior receipts.
- Import all five distinct RIPL texts still present in production member records idempotently; keep missing text and unknown date/version explicitly unknown. The live DB has no separate historical RIPL collection, so overwritten older acceptances cannot be reconstructed from it.
- No SQL migration is used because this application uses MongoDB/Mongoose.
- Preserve unrelated local edits in `server/src/controllers/member/danaDarurat.controller.js`.

---

## File Structure

- `server/src/models/riplMaster.model.js`: immutable version key, display label, draft/published RIPL text, imported date-range metadata, and activation metadata.
- `server/src/models/memberRiplRequirement.model.js`: per-member current requirement and actor audit.
- `server/src/models/memberRiplAcceptance.model.js`: immutable signed acceptance history.
- `server/src/controllers/admin/riplMaster.controller.js`: draft CRUD, activation, member request/cancel, and history responses.
- `server/src/routes/riplMaster.routes.js`: RIPL admin API endpoints.
- `server/src/services/ripl.service.js`: active version lookup, requirement check, acceptance write, and member status projection.
- `server/src/controllers/member/ripl.controller.js`: active terms and authenticated member acceptance.
- `server/src/routes/member.routes.js`, `server/src/routes/public.routes.js`, `server/src/routes/admin.routes.js`: mount the APIs and gate savings endpoints.
- `server/src/utils/permissions.js`, `client/src/pages/Operators.jsx`, `client/src/Layout/Sidebar.jsx`: operator permission and sidebar navigation.
- `client/src/pages/RiplMaster.jsx`: draft/version management and history.
- `client/src/pages/Members.jsx`, `client/src/pages/MemberDetail.jsx`: status/filter, per-member and selected-member RIPL request actions.
- `server/scripts/import-ripl-history.js` and `server/scripts/ripl-history-snapshots/`: hash-verified audited content snapshot import, run from the deployed API container after release.

## API Contract

- `GET /api/public/ripl/active` returns `{success:true,data:{version,title,content,contentHash}}` or a stable `RIPL_NOT_CONFIGURED` error.
- `GET /api/public/check-member/:uuid` includes only `riplStatus`, `requiredRiplVersion`, and safe status metadata in addition to its existing response fields.
- Admin CRUD and member request/cancel endpoints are mounted under `/api/admin/ripl-master`; request routes are `/members/:uuid/requirement`, `/members/:uuid/requirement/cancel`, and `/members/requirements/bulk`.
- `POST /api/member/ripl-acceptance` requires member JWT and `{version,signatureImage}`; it verifies the exact assigned active version and appends the acceptance receipt.
- A pending member receives HTTP 409 and `{success:false,code:"RIPL_REACCEPTANCE_REQUIRED",requiredVersion}` from protected savings read/write and withdrawal routes.

## Tasks

### Task 1: Add RIPL data models and service

**Files:** create the three model files and `server/src/services/ripl.service.js`.

- [ ] Add unique internal `versionKey` and indexed `status` to `RiplMaster`; store `displayLabel`, `title`, `content`, SHA-256 `contentHash`, known historical date bounds, creator/updater/activator references, and timestamps. Historical snapshots with the same legacy label use distinct hash-based keys.
- [ ] Add append-only requirement records with member, exact version key, requester/canceller/acceptor actor and timestamps; enforce only one pending requirement per member with a Mongo partial unique index.
- [ ] Add unique `(memberUuid, version)` acceptance with exact text, content hash, stored signature path, acceptance source, and timestamp; expose no update/delete operation.
- [ ] Export service functions `getActiveRipl()`, `getMemberRiplState(uuid)`, `requireCurrentRiplAcceptance(uuid)`, `requestMemberRipl(uuid,version,actor)`, `cancelMemberRiplRequirement(uuid,actor)`, and `acceptMemberRipl({uuid,version,signatureImage})`.
- [ ] Make acceptance use a Mongoose transaction when replica-set transactions are available; on standalone Mongo, order writes so the requirement is cleared only after receipt creation and make duplicate `(memberUuid,version)` retries idempotent.
- [ ] Run `node --check` on the new JavaScript files.

### Task 2: Add authenticated and admin APIs

**Files:** create admin/member controllers and `server/src/routes/riplMaster.routes.js`; modify `server/src/routes/admin.routes.js`, `member.routes.js`, `public.routes.js`.

- [ ] Implement draft create/update/list and activation; reject edits to active or archived content and archive the previous active version atomically.
- [ ] Implement member requirement set/cancel and bulk set with UUID validation, active-version validation, requester audit, and affected-member count.
- [ ] Implement public active-content response and add safe RIPL state to the existing member status response without exposing signature data.
- [ ] Implement member-authenticated acceptance; save the signature using existing `saveBase64ImageToFile` member storage, reject missing/invalid image and any stale version, then update the member's latest `ripl*` compatibility fields after the receipt is durable.
- [ ] Add a shared member gate to savings list/detail/summary/create and savings-withdrawal state/submit handlers; leave receipts, profile, loans, and admin savings routes unchanged.
- [ ] Add API response codes and messages `RIPL_NOT_CONFIGURED`, `RIPL_REACCEPTANCE_REQUIRED`, `RIPL_VERSION_MISMATCH`, and `RIPL_SIGNATURE_REQUIRED`.
- [ ] Run `node --check` for changed backend modules and inspect route registration order to ensure `/bulk` is declared before `/:uuid`.

### Task 3: Add operator permissions and RIPL Master UI

**Files:** modify `server/src/utils/permissions.js`, `client/src/pages/Operators.jsx`, `client/src/Layout/Sidebar.jsx`, `client/src/App.jsx`; create `client/src/pages/RiplMaster.jsx`.

- [ ] Add `riplMaster:{view,create,edit,delete}` to default operator permissions; admin keeps its existing permission bypass.
- [ ] Add a Master Data child item `RIPL Master` visible only to authorized roles and register its route under the existing protected route wrapper.
- [ ] Build a table of draft, active, and archived versions with title, label, timestamps, actor, full-text preview, and create/edit/activate actions.
- [ ] Require explicit confirmation before activation; show version/title and explain that activation alone does not request signatures from members.
- [ ] Run `npm run build` from `client/` and resolve build errors.

### Task 4: Add Master Anggota per-member/bulk actions

**Files:** modify `client/src/pages/Members.jsx`, `client/src/pages/MemberDetail.jsx`, and `server/src/controllers/admin/member.controller.js` only if the existing response needs batched RIPL status projection.

- [ ] Include RIPL state and pending requirement version in member-list data with batched queries, never one query per row.
- [ ] Add Current, Re-sign requested, Snapshot missing, and Legacy/unknown filters and a visible status badge.
- [ ] Add row action `Minta TTD RIPL terbaru`; add selected-row bulk action; confirmation displays the exact active version and number of affected members.
- [ ] Permit cancellation only while pending and display requester/time for audit; do not send external messages.
- [ ] Run `npm run build` from `client/` and inspect the changed table/detail rendering.

### Task 5: Import audited historical RIPL texts

**Files:** create `server/scripts/import-ripl-history.js`; use the exact five `.txt` snapshots listed in `memory-agent/koperasi-eks/BACKUP/ripl_content_snapshot_20261202/manifest.json`.

- [ ] Read the bundled audited texts (or explicit path argument); verify all SHA-256 values against the manifest before database writes.
- [ ] Upsert each imported record by content hash, retain original version label and only known date range, and label unknown version/date without inventing chronology.
- [ ] Match every non-empty production member RIPL snapshot by exact hash; abort before writes if any member snapshot is unmatched or audited manifest counts are missing.
- [ ] Upsert the five versions and append one historical receipt per matching member using stored agreement time and signature reference. Keep unknown time/version unknown; do not auto-request signatures or change member registration/status/balance fields.
- [ ] Activate only the latest known snapshot (date range 2026-09-09 through 2026-12-01) when the database has no active RIPL; otherwise preserve the existing active version.
- [ ] Print only hash, version metadata, and aggregate counts; never print member names, UUIDs, signatures, or credentials.
- [ ] Run no-write hash validation locally; run the idempotent database import automatically from the API container after the matching production deployment.
- [ ] Production read-only audit baseline: 239 members; 200 have RIPL text/signature; five distinct content hashes; 183 have agreement date and label; 17 have neither; 39 have no RIPL text. There is no separate RIPL/history collection in production.
- [ ] Show per-version accepted-member counts and a protected member-by-member acceptance history in RIPL Master.

### Task 6: Build, release, and verify

**Files:** only files listed above plus this plan/spec.

- [ ] Run `node --check` on changed server files and `npm run build` for `client/`; do not include unrelated local edits.
- [ ] Review `git diff --check` and stage only RIPL files, plan/spec, and import code.
- [ ] Commit and push the `main` feature to `bimapopo345/koperasi-eks`; sync the verified company fork `sakuradev01/koperasi-eks` using its normal release workflow.
- [ ] Wait for the company production workflow; confirm its hash-verified historical import completed after the API models are deployed.
- [ ] Verify public active RIPL, unauthenticated member-route rejection, authenticated admin route reachability, and public health; do not create or sign a real member record during release checks.

## Spec Coverage Self-Review

- Version CRUD/immutability and activation audit: Tasks 1–3.
- Per-member/bulk Master Anggota actions, filters, cancellation and operator: Tasks 2–4.
- Student-facing API contract and server-side savings/withdrawal gate: Task 2 (paired with Student plan).
- Immutable acceptance, preserved member compatibility fields, and legacy import: Tasks 1, 2, and 5.
- No auto-force, no notifications, no invoice TOS reuse, and no SQL: Global Constraints and Tasks 2/5.
- Production release and live verification: Task 6.
