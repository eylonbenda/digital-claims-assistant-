# Attach a file from the computer while writing to the insurer, and replace an outdated document (design)

Status: draft for approval, 2026-11-30. Builds on the reply-from-claim design (`2026-11-30-reply-from-claim-design.md`).

## Why
- **The clerk can't attach a new file from the email form.** She is answering an insurer from inside the claim, and the file the insurer asked for (an up-to-date vehicle licence, say) is on her computer. The compose form only offers files already on the claim, so she has to leave the form, upload, and come back.
- **There is no "replace".** If she uploads the new licence, the old one stays. The next full submission attaches both, and "צפה בקובץ" shows whichever came last.

The pilot claim that raised this: the insurer opened a settlement and held it "pending a valid vehicle licence"; the clerk had the new one as a WhatsApp image.

## Goals
- Attach a file from the computer inside the compose form. It lands in the claim and is checked for sending.
- On a claim that is already sent, the compose form shows what is likely still needed, not every file the insurer already has.
- Uploading a newer document of a single-file type replaces the old one: the old one stops being shown or sent, but is kept and can be restored.

## Non-goals
- Real deletion as part of replacing. The existing manual delete in the "קבצים" tab is unchanged.
- Replacement on the client's intake upload (`/c/[token]`). It keeps appending as today. *My call:* the client is not the one who knows which licence is current.
- Recording exactly which document went in which email. "Already sent" is approximated by time; see below.
- Drag-and-drop into the compose form. The button comes first.

## Anti-goals
- **Losing the only good copy of a document.** The type comes from an AI classifier that can be wrong. A misfiled photo must never make the real licence unrecoverable.
- **Hiding a file the clerk still needs** on a multi-file type: a licence has two sides, and damage photos are many files.

## Approaches
**Attaching:**
1. **Upload to the claim, then check it** — chosen. It reuses `POST /api/claims/[id]/documents` (`type: "auto"`), so the send route is unchanged (it sends claim document ids only).
2. A one-off attachment that never enters the claim. Rejected: it needs a new upload path to the provider, and the file ends up existing only inside an email bubble, which is the problem we are fixing.

**Replacing:**
1. **Soft replace with restore** — chosen by the user. The old row is marked superseded, not deleted.
2. Hard delete of the old row and file. Rejected: irreversible, combined with an imperfect classifier.

**Already-sent files:**
1. **Split by time** — chosen. Files uploaded after the claim was sent are listed; earlier ones are collapsed under "already sent".
2. Show only the upload button. Rejected: a file the client or appraiser added after sending is on the claim but was never sent, and she'd have to re-upload it.

## Design

### Data — migration `019_document_superseded.sql`
- `claim_documents.superseded_at timestamptz null` and `superseded_by uuid null references claim_documents(id) on delete set null`, plus schema_migrations `'019'`.
- A row with `superseded_at` set is **inactive**.
- **Apply before merge.** Every document read filters on the new column, so code without the migration would fail. The migration-guard label enforces this. State it in the handoff.

### Which types replace
`SINGLE_FILE_TYPES` in `lib/claims/agent-doc-types.ts`:

`vehicle_reg`, `id_card`, `bank_details`, `no_claim_confirmation`, `insurance_history`, `lien_release`, `info_consent`, `power_of_attorney`, `vat_offset_confirmation`, `police_report`, `loss_confirmation`.

*My call, please check:* invoices, receipts, appraiser reports, payment notices and the demand form are left out. A supplementary invoice or appraiser report, or a second partial payment, sits beside the first; it doesn't replace it. `drivers_license` (two sides), `car_photo`, `third_party_doc`, `keys` and `other` always append.

### Upload with replace
Applies on every agent upload path:
- `POST /api/claims/[id]/documents` — the drop zone, "העלאת מסמך לתיק", a checklist row, and the new compose button;
- `POST /api/claims/[id]/documents/from-email`.

Behavior:
- After the new row is stored, if its final type (detected or chosen) is in `SINGLE_FILE_TYPES`, every other active row of that type on the claim gets `superseded_at = now()` and `superseded_by = <new id>`.
- A `document_replaced` claim event is written with `{ type, new_id, old_ids }`.
- The response adds `replaced: [{ id, uploaded_at }]`, empty when nothing was replaced.
- Retyping a document (PATCH `[docId]`) into a single-file type that already has an active row also replaces. That covers a misclassified upload that the clerk then fixes.

### Restore
- When a document is retyped away from its type, or deleted, whatever it replaced is restored automatically (`restoreReplacedBy`, run before the delete). *Added after review:* otherwise fixing a misclassified upload would leave the real document hidden.
- `POST /api/claims/[id]/documents/[docId]/restore` clears `superseded_at` / `superseded_by` on that row. The newer file stays, so both are now active.
- The UI then shows both, and the clerk deletes or retypes the one she doesn't want.
- A `document_restored` event is written.

### Every read of documents sees active rows only
These must filter `.is("superseded_at", null)`:
- the dashboard claim page (checklist, counts, "צפה בקובץ", compose list);
- the dashboard index;
- `submission/build.ts`;
- `emails/send` (document ids must be active, so a superseded id is rejected as `documentNotOnClaim`);
- the handling route's doc check;
- `tasks/runner.ts`;
- `demand/suggest-on-file.ts`;
- `brief/brief.ts`;
- `outbound/load.ts`;
- the claim API route;
- the intake page.

Exceptions:
- The "קבצים" tab additionally lists superseded rows in a collapsed "הוחלפו (n)" section, each with "שחזר".
- Delete (`[docId]` DELETE) works on any row.

### Compose form
- **Top: "צירוף קובץ מהמחשב"** (`multiple`, images/PDF).
  - Each file uploads with `type: "auto"`. During upload the send button is disabled.
  - The new file appears at the top of the list, already checked, labelled by its detected type plus "(חדש)".
  - If it replaced something, a line appears under it: "החליף את <סוג> הקודם · ביטול". "ביטול" calls restore.
  - Upload errors (415 unsupported type, 413 over 20MB, other) show inline, and the rest of the form keeps its state.
  - After an upload the page refreshes (`router.refresh()`) so the checklist updates. Files uploaded in this form stay listed and checked across the refresh: merge by id.
- **"קבצים שנוספו לתיק אחרי השליחה"** — active documents with `uploaded_at` later than the claim's last full submission. That is the latest `submission_confirmed` event, falling back to `claims.submitted_at`. Unchecked.
- **"קבצים שכבר נשלחו"** — the rest, collapsed by default.
- On a claim with no send time at all, every file is listed in one list, as today.
- A file uploaded from the form stays on the claim even if the email is never sent. That is intentional: it is a claim document.

## Settled after the builder check (my calls unless noted)
- **Files shared by several rows.** One storage file can carry several rows, e.g. an appraiser report that also files the fee invoice (`lib/claims/shared-files.ts`).
  - Superseding hides only the row of the replaced type. It never touches the storage file or the other rows on the same path.
  - `DELETE [docId]` keeps reading all rows, superseded included, so `deletionPlan` still cascades correctly.
- **The replacement is visible wherever it happens, not only in the compose form.** No confidence gate.
  - The drop zone's per-file result line, the upload dialog, a checklist row and from-email all show "החליף את <סוג> הקודם · ביטול".
  - The "הוחלפו (n)" section in "קבצים" keeps restore available later.
  - A classifier result of `other` never replaces, since `other` is not a single-file type.
- **History is unaffected.**
  - Sent emails keep their own `claim_email_attachments` rows (their own `storage_path`), so they never read through `claim_documents`.
  - Generated forms live in their own table.
  - A replace never reopens tasks.
- **One read helper, enforced.**
  - `activeDocuments(q)` (adds `.is("superseded_at", null)`) in `lib/claims/active-documents.ts` is used by every document read except DELETE and the "הוחלפו" listing.
  - A guard test scans `web/src` for `from("claim_documents")` reads that bypass it, with an explicit allow-list for the two exceptions.
  - There are 14 non-test files today. The plan lists every one.
- **"After sending" means after the latest full submission**: the latest `submission_confirmed`, falling back to `claims.submitted_at`. A submission re-sends every file. An in-app email sends only the files picked, so it doesn't move the cutoff.
- **Compose state after refresh.**
  - A file uploaded in the form stays listed while the server list has it as active, or doesn't have it yet.
  - It drops out if the server list shows it superseded (a concurrent newer upload).
- **Restore.**
  - On an already-active row it is a no-op 200. It is blocked on a closed claim (409), like PATCH and DELETE.
  - After a restore, the next upload of that type supersedes every active row of it.
- **Limits are unchanged:** 20MB per upload, the send route's 20MB total budget, the existing sniffer (JPG/PNG/HEIC/PDF), and one classifier call per file as the drop zone does today.

## Left to the builder
- Exact Hebrew labels beyond those quoted.
- Whether the replace step is one SQL update or done in `store-document.ts`. It must run after the new row exists, and a failure there must not fail the upload: report it, and the new file is simply added.
- Concurrency: two uploads of the same single-file type at once may both supersede each other's predecessor. The result is one active newest file, which is acceptable.
