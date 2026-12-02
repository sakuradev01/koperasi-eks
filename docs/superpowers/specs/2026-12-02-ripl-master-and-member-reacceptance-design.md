# Master RIPL and Member Reacceptance

**Date:** 2026-12-02
**Status:** Approved for implementation 2026-12-02
**Applications:** Koperasi SAMIT (`koperasi-eks`, MongoDB) and Student Dashboard (CodeIgniter 4)

## Goal

Let authorized Koperasi staff manage versioned RIPL terms, mark selected members to sign the latest active RIPL again from Master Anggota, and require that consent before members continue to use savings. Preserve the exact content, timestamp, and signature for every acceptance.

## Design choice

Use a versioned RIPL Master in Koperasi and an immutable acceptance record per member and version. Admins activate a version and explicitly select members through the Master Anggota action **Minta TTD RIPL terbaru**. Activating a version alone does not force every member to sign again. This matches the requested per-member control.

The Master RIPL is separate from the existing invoice TOS collection. Reusing invoice TOS would mix unrelated agreement types and existing invoice templates.

## Current findings

- The production Koperasi `members` collection has 239 members. 183 carry the label `tabungan-2026-05-12-v2`; 56 have no version label.
- The 200 saved RIPL texts reduce to five exact text snapshots. The v2 label is attached to four different texts: 13 records dated May 12–June 1, one variant dated May 13, 88 records dated June 3–September 8, and 81 records dated September 9–December 1. Seventeen legacy texts have no version or agreement date; 39 members have no saved RIPL text.
- The DB has no dedicated RIPL history collection. `Member` keeps only its latest `riplText`, `riplVersion`, `riplAgreedAt`, and `signatureImage`. The existing `tos` collection contains invoice templates, not savings RIPL.
- Student Dashboard checks membership through `/api/public/check-member/:uuid`, submits initial RIPL consent through `/api/public/register-koperasi`, and then loads savings through the member API. Current resubmission is for rejected registration and would change a member's registration state, so reacceptance needs a separate endpoint.
- Koperasi is a MongoDB/Mongoose application; implementation will add application collections and an idempotent historical import, not a SQL file.

See [`RIPL_MASTER_MEMBER_AUDIT_20261202.md`](../../../../memory-agent/koperasi-eks/RIPL_MASTER_MEMBER_AUDIT_20261202.md) and [`RIPL_KOPERASI_FLOW_AUDIT_20261202.md`](../../../../memory-agent/student-dashboard/RIPL_KOPERASI_FLOW_AUDIT_20261202.md) for the full DB and cross-app map. Exact non-PII RIPL text snapshots and config backups are in the dated `memory-agent` backup folders.

## Staff experience

### Sidebar and RIPL Master

- Add **RIPL Master** under Koperasi Master Data, with a dedicated `riplMaster` permission key for operator view/create/edit actions.
- List each version with version label, title, status (Draft, Active, Archived), creator, creation time, and activation time.
- Staff can create and edit drafts and preview the full text before activation.
- Activation creates an immutable published version. Editing the content later requires a new draft/version. The previous active version remains in history and is not deleted.
- Only one version is active at a time. An activation records who activated it and when.

### Master Anggota action

- Add a per-member button **Minta TTD RIPL terbaru** and a bulk action for selected rows.
- The action is available only when a RIPL version is active. Confirmation shows the exact active version and member count before applying it.
- The action sets that member's required RIPL version and records the operator and request timestamp. It does not change registration approval, membership status, balances, savings history, or the previous RIPL acceptance.
- Show a status badge and filter in Master Anggota: Current, Re-sign requested, RIPL snapshot missing, and Legacy/unknown version. Allow staff to cancel a pending request before the member signs, with an audit record.
- The button marks the requirement inside the system. Sending WhatsApp/SMS/email notifications is out of scope; do not imply a message was sent.

## Student experience and API gate

- When a marked member opens Tabungan, Student Dashboard displays the required active RIPL version, full terms, read/agree control, and the existing digital-signature interaction.
- Until the member submits a valid acceptance, the savings page remains gated and savings submission/withdrawal actions are unavailable.
- Submit reacceptance through a separate member-authenticated endpoint; do not call the registration/resubmit endpoint, because that would reset registration or membership state.
- On successful acceptance, append an immutable receipt containing member, RIPL version, exact accepted text (or immutable version reference plus verified content hash), signature reference, and accepted timestamp. Clear the pending requirement and return to the unchanged savings state.
- `GET /api/public/check-member/:uuid` reports the pending version/status needed for the Student decision. A public read endpoint may serve only the active RIPL content. Member identity, signature, and receipt history remain private.
- Koperasi member APIs for savings submission and withdrawal validate the pending RIPL requirement on the server and return a stable `RIPL_REACCEPTANCE_REQUIRED` response when blocked. UI-only enforcement is insufficient.
- If the active RIPL endpoint is unavailable, show a safe retry/maintenance state. Do not fall through to savings or accept a stale version.

## Data model and history

Create separate Mongoose models/collections:

1. `RiplMaster`: immutable published versions and editable drafts, content, status, created/updated/activated by and timestamps.
2. `MemberRiplRequirement`: member, required version, request status, requested/cancelled by and timestamps. Keep one pending requirement per member/version.
3. `MemberRiplAcceptance`: append-only member/version acceptance, exact text snapshot or immutable reference plus hash, accepted timestamp, signature reference, and source. Prevent duplicate submissions for the same member/version.

Keep the legacy `Member.ripl*` fields for existing views and integrations, updating them only to the latest successful acceptance. They are not the acceptance history source of truth.

Historical import is idempotent by exact text hash. Import each of the five distinct saved texts once. Preserve version labels and known date range where present. Keep the 17 unversioned texts marked `Legacy/unknown` with no invented date or version order. Do not fabricate an RIPL text for the 39 members without one; make them filterable so an admin can decide whether to request the active RIPL. Do not automatically assign a re-sign requirement to all members during import or activation.

## Permissions, audit, and error handling

- Only users with the new RIPL permission can manage drafts, activate versions, or mark/cancel member requirements. Admin follows the existing permission bypass rule.
- Activation and member requirement actions store actor and timestamp. Acceptance records cannot be edited or deleted through regular admin CRUD.
- Validate that the requested version exists and is active. Reject empty text, missing signature, duplicate pending requirements, and duplicate acceptance submissions with clear API errors.
- A member may only accept the version currently assigned to that member. Recheck the requirement and active version inside the backend write path to avoid stale-tab races.
- Existing registration, rejection/resubmit, member approval, balances, and savings data keep their current behavior.

## Acceptance criteria

1. Sidebar contains RIPL Master, with operator permission filtering.
2. Staff can create a draft, preview it, activate a new immutable version, and see previous versions in history. Each version shows its member acceptance count and a protected member-by-member acceptance history (member, UUID, acceptance date, source, and whether signature evidence is retained).
3. Master Anggota offers per-member and bulk **Minta TTD RIPL terbaru** actions for the active version, shows pending state, and records the requesting operator.
4. Only members explicitly marked by admin are gated when they open Student Tabungan.
5. A marked member must read/accept and submit a digital signature before accessing or submitting savings/withdrawal actions; direct API calls are also blocked until acceptance.
6. Reacceptance does not reset registration approval or membership status and does not change historical savings data.
7. Each acceptance preserves its version, accepted text/hash, signature reference, and timestamp. A later acceptance does not overwrite the earlier receipt.
8. Historical import is repeatable without duplicates and faithfully records five unique texts and the matching member acceptance receipts; unknown legacy dates/versions stay unknown and missing snapshots remain missing. The audited RIPL content snapshots ship with the private Koperasi application so the deployment job can perform the one-time idempotent import against the production member collection.
9. Existing invoice TOS templates and invoice behavior are unaffected.

## Out of scope

- Automatically forcing every member to sign after activation.
- Sending WhatsApp, SMS, email, or push notifications.
- Editing/deleting historical acceptance records or rewriting existing balances/member approvals.
- Inferring missing RIPL text, version labels, or timestamps from member creation dates.
- Treating the invoice TOS collection as the savings RIPL Master.
