# Compose upload + soft replace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- The clerk attaches a file from her computer inside the email form.
- On a sent claim, the form lists the files added since the last full submission.
- A new upload of a single-file document type soft-replaces the old one: it is hidden and never sent, but can be restored.

**Architecture:**
- Migration 019 adds `superseded_at` / `superseded_by` to `claim_documents`.
- Every document read goes through `activeDocuments(q)`, and a guard test enforces it.
- Replacing is one shared server helper, called by every agent upload path and by retype.
- The UI shows "החליף את … · ביטול" wherever an agent uploads.
- The compose form uploads through the existing documents endpoint, so the send route is unchanged.

**Tech Stack:** Next.js 16 (read `web/node_modules/next/dist/docs/` before Next-specific code), TypeScript, Supabase JS, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-compose-upload-replace-design.md`

## Global Constraints
- **Migration file:** `web/db/migrations/019_document_superseded.sql`.
  - Columns: `superseded_at timestamptz null` and `superseded_by uuid null references claim_documents(id) on delete set null`.
  - Insert `'019'` into `public.schema_migrations`, with `on conflict do nothing`.
  - Mirror it in `web/db/schema.sql`. Safe to re-run (`add column if not exists`).
  - It must be applied before merge. Say so in the PR body.
- **`SINGLE_FILE_TYPES`**, exactly: `vehicle_reg`, `id_card`, `bank_details`, `no_claim_confirmation`, `insurance_history`, `lien_release`, `info_consent`, `power_of_attorney`, `vat_offset_confirmation`, `police_report`, `loss_confirmation`.
- **Replace runs on agent upload paths only:** `POST /api/claims/[id]/documents`, `POST …/documents/from-email`, and PATCH `…/documents/[docId]` (retype). Never on `POST /api/claims/documents`, the client intake.
- **Supersede touches only rows** of the same claim, the same type, active, and with an id other than the new one. It never touches storage objects or other rows on the same `storage_path`.
- **A replace failure never fails the upload.** Report it with `reportError(where, err, { claimId, step: "replace" })` and return `replaced: []`.
- **Events:**
  - `document_replaced`: `{ type, new_id, old_ids }`
  - `document_restored`: `{ id, type }`
- **Restore:**
  - `POST /api/claims/[id]/documents/[docId]/restore`.
  - 200 `{ ok: true }`, also as a no-op on an active row.
  - 409 on a closed claim; 404 for a document not visible through RLS.
- **"After sending" cutoff:** the latest `submission_confirmed` `created_at`, else `claims.submitted_at`, else no cutoff (one list).
- **Copy, verbatim:**
  - replaced line: `החליף את ${docLabel(type)} הקודם` with button `ביטול`
  - compose button: `צירוף קובץ מהמחשב`
  - lists: `קבצים שנוספו לתיק אחרי השליחה` and (collapsed) `קבצים שכבר נשלחו`
  - new-file suffix: ` (חדש)`
  - files-tab section: `הוחלפו (${n})`, each with `שחזר`
- **Repo is public:** fixtures use fictional values only.
- Files are CRLF; keep each file's existing endings.

## Review Focus
1. A misclassified upload (a photo detected as `vehicle_reg`) hides the real licence. The clerk must see the "החליף… · ביטול" line on that upload path, and restore must bring the old one back into the checklist and sends (Task 2 restore test, Task 3 drop-zone test).
2. A row that shares its storage file with another type (appraiser report + fee invoice) is never superseded or deleted by a replace of a different type (Task 2 test).
3. A superseded document id posted to `emails/send` is refused as `documentNotOnClaim`, and the full submission doesn't attach it (Task 1 tests).
4. The compose list after `router.refresh()` keeps a just-uploaded file checked, and drops one the server now reports superseded (Task 4 test).
5. Deleting a superseded original still cascades through `deletionPlan`, because DELETE reads all rows (Task 1 test).

---

### Task 1: Migration + active-only reads

**Files:**
- Create: `web/db/migrations/019_document_superseded.sql`. Modify: `web/db/schema.sql` (the `claim_documents` table).
- Create: `web/src/lib/claims/active-documents.ts` and `active-documents.test.ts` (helper + guard).
- Modify every read below to wrap it in `activeDocuments(...)`:
  - `app/api/claims/[id]/emails/send/route.ts` (both reads)
  - `app/api/claims/[id]/handling/route.ts`
  - `app/c/[token]/page.tsx`
  - `app/dashboard/[id]/page.tsx`
  - `app/dashboard/page.tsx`
  - `lib/brief/brief.ts`
  - `lib/demand/suggest-on-file.ts` (the existing-fee-invoice check at ~line 70)
  - `lib/outbound/load.ts`
  - `lib/submission/build.ts`
  - `lib/tasks/runner.ts`
  - `lib/email/business-reply-apply.ts` if present on the branch base
- Allow-listed, left unfiltered:
  - `app/api/claims/[id]/documents/[docId]/route.ts` (PATCH target load; DELETE sibling read for `deletionPlan`)
  - `app/api/claims/[id]/route.ts` (claim delete removes every stored object)
  - `lib/demand/suggest-on-file.ts`'s read of the source document by id
  - inserts/updates/deletes everywhere

**Interfaces:**
- Produces:
  - `activeDocuments<Q extends { is(column: string, value: null): Q }>(q: Q): Q` — returns `q.is("superseded_at", null)`.
  - Exported const `ACTIVE_DOCS_ALLOW: { file: string; reason: string }[]`.

- [ ] **Step 1: Failing tests** in `active-documents.test.ts`:
  - `activeDocuments adds the superseded_at filter`: with a fake `q` whose `is` records its args, the result is `q` and the args are `["superseded_at", null]`.
  - `every claim_documents read in src goes through activeDocuments`:
    - Walk `web/src` for `.ts`/`.tsx` files, excluding `*.test.*`.
    - For each `from("claim_documents")` occurrence, take the enclosing statement: from the previous `;`, `{` or `}` up to the next `;`.
    - Pass when the statement contains `.insert(`, `.update(` or `.delete(`, or contains `activeDocuments(`, or the file is in `ACTIVE_DOCS_ALLOW`.
    - Assert the list of offenders `toEqual([])`, printed as `file:line`.
  - `the allow-list names only files that still read claim_documents`: every `ACTIVE_DOCS_ALLOW.file` exists and still contains `from("claim_documents")`.
- [ ] **Step 2:** `npx vitest run src/lib/claims/active-documents.test.ts` → FAIL (module missing, then offenders listed).
- [ ] **Step 3:** Write the migration and schema change, the helper, and wrap every read listed above. Fix any fake Supabase builders in existing tests that lack `is` (add `is` returning the builder).
- [ ] **Step 4: Tests pinning Review Focus 3 and 5**:
  - In the send route's test: `refuses a superseded document id` → 400 with `EMAIL_COPY.documentNotOnClaim`, when the fake returns no row for the filtered read.
  - In `[docId]/route.test.ts`: `DELETE of a superseded original still removes its filings` → the sibling read is not filtered, and `deletionPlan` gets every row on the path.
- [ ] **Step 5:** `npx vitest run` → all pass; `npx tsc --noEmit -p .` → clean.
- [ ] **Step 6: Commit** `feat(docs): superseded documents (migration 019) and active-only reads`.

### Task 2: Replace on upload, retype; restore route

**Files:**
- Modify: `web/src/lib/claims/agent-doc-types.ts` (+ test). Create: `web/src/lib/claims/replace.ts` and `replace.test.ts`.
- Modify:
  - `app/api/claims/[id]/documents/route.ts` and its test
  - `…/documents/from-email/route.ts`
  - `…/documents/[docId]/route.ts` (PATCH) and its test
- Create: `app/api/claims/[id]/documents/[docId]/restore/route.ts` and its test.

**Interfaces:**
- Consumes: `activeDocuments` (Task 1).
- Produces:
  - `SINGLE_FILE_TYPES: ReadonlySet<string>` and `isSingleFileType(type: string): boolean` (agent-doc-types.ts).
  - `supersedeOthers(svc: SupabaseClient, input: { claimId: string; type: string; newId: string; where: string }): Promise<{ id: string; uploaded_at: string }[]>`. It never throws; it reports and returns `[]` on error, and returns `[]` for a non-single-file type.
  - Upload/from-email/PATCH responses gain `replaced: { id: string; uploaded_at: string }[]`.

- [ ] **Step 1: Failing tests**:
  - `agent-doc-types.test.ts`:
    - `SINGLE_FILE_TYPES is exactly the spec list` (toEqual the 11 types);
    - `drivers_license, car_photo, other, appraiser_report, garage_invoice, payment_notice are not single-file`;
    - every single-file type is in `AGENT_DOC_TYPES`.
  - `replace.test.ts` (fake svc recording calls):
    - `supersedes the other active rows of a single-file type`: the update sets `superseded_at` and `superseded_by: newId`, filtered by claim, type, `superseded_at is null` and `id != newId`; it writes the `document_replaced` event `{ type, new_id, old_ids }` and returns the old rows.
    - `does nothing for a multi-file type` (`car_photo`) → no update, `[]`.
    - `nothing to replace → no event, []`.
    - `an update error is reported and returns []` (no throw).
  - documents `route.test.ts`:
    - `a single-file upload returns what it replaced` → `replaced` echoes `supersedeOthers`.
    - `a car photo returns replaced: []`.
  - `[docId]` PATCH test: `retyping into a single-file type replaces the older one`.
  - restore `route.test.ts`:
    - `clears superseded_at and superseded_by and writes document_restored` → 200;
    - `an active row is a no-op 200`;
    - `closed claim → 409`;
    - `invisible doc → 404`;
    - `unauthenticated → 401`.
  - Review Focus 2: in `replace.test.ts`, `rows of another type on the same storage_path are untouched`. The update is filtered by `type`, and no storage call is made.
- [ ] **Step 2:** Run these tests → FAIL.
- [ ] **Step 3:** Implement. Call `supersedeOthers` after the new row and the task engine run in the upload route, after the type update in PATCH, and after storing in from-email. The restore route follows the `[docId]` route's RLS-probe-then-service-write pattern.
- [ ] **Step 4:** `npx vitest run src/lib/claims src/app/api/claims` → PASS.
- [ ] **Step 5: Commit** `feat(docs): a new single-file document soft-replaces the old one; restore`.

### Task 3: Show and undo a replacement where agents upload; files-tab section

**Files:**
- Modify:
  - `app/dashboard/[id]/DocDropZone.tsx`
  - `app/dashboard/[id]/AgentDocUpload.tsx`
  - `app/dashboard/[id]/ChecklistPanel.tsx` (`RowUpload`)
  - `app/dashboard/[id]/ClaimDocuments.tsx`
  - `app/dashboard/[id]/page.tsx` (a second, unfiltered read of superseded rows for the files tab; add its file to `ACTIVE_DOCS_ALLOW` only if it is a separate statement filtered on `not superseded_at is null`, otherwise express it as `.not("superseded_at", "is", null)` and allow-list with reason "superseded listing")
- Create: `app/dashboard/[id]/ReplacedNote.tsx`. It is a client component that takes `{ claimId, replaced, type }` and renders the line with a `ביטול` button. The button POSTs restore for each replaced id and then calls `router.refresh()`.

**Interfaces:**
- Consumes: the `replaced` response field and the restore route (Task 2); `docLabel(type)`.
- Produces: `ReplacedNote` (used again by Task 4).

- [ ] **Step 1: Failing tests** (Vitest + Testing Library, if the repo has component tests; otherwise extract the decision as a pure function `replacedLabel(type: string): string` in `ReplacedNote.tsx`'s sibling `replaced-copy.ts` and test that):
  - `replacedLabel("vehicle_reg")` → `"החליף את רישיון רכב הקודם"`, using `docLabel`'s actual label.
  - Review Focus 1: `the drop zone shows the note for an upload that replaced something`. Test the drop zone's row-state reducer if it is extractable; otherwise this is covered in the final manual check and noted in the ledger.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement.**
  - Render `ReplacedNote` under each finished upload whose response had `replaced.length > 0`: drop zone row, upload dialog, checklist row.
  - In `ClaimDocuments`, add a collapsed `<details>` section, `הוחלפו (${n})`. It lists superseded rows (label, upload date, view link) with a `שחזר` button that calls restore and then refreshes.
- [ ] **Step 4:** `npx vitest run` and `npx tsc --noEmit -p .` → PASS / clean.
- [ ] **Step 5: Commit** `feat(docs): show and undo a replacement; replaced files section`.

### Task 4: Compose — upload from the computer, files split by the last submission

**Files:**
- Modify:
  - `app/dashboard/[id]/ComposeEmail.tsx`
  - `app/dashboard/[id]/ClaimTimeline.tsx` (prop pass-through)
  - `app/dashboard/[id]/page.tsx` (`composeDocuments` gains `uploadedAt`, plus `sentCutoff`)
  - `lib/email/copy.ts`
- Create: `web/src/lib/email/compose-files.ts` and `compose-files.test.ts`.

**Interfaces:**
- Consumes: the documents upload response `{ id, type, detected?, replaced }` (Task 2) and `ReplacedNote` (Task 3).
- Produces:
  - `ComposeDocument = { id: string; label: string; uploadedAt: string }`.
  - `splitBySend(docs: ComposeDocument[], cutoff: string | null): { since: ComposeDocument[]; sent: ComposeDocument[] }`. With a null cutoff, everything goes to `since` and `sent` is `[]`. A doc whose `uploadedAt` is strictly after the cutoff is in `since`.
  - `mergeUploaded(server: ComposeDocument[], local: ComposeDocument[], serverActiveIds: Set<string>, serverLoaded: Set<string>): ComposeDocument[]`. This is Review Focus 4: keep a local doc if `serverActiveIds` has it, or if `serverLoaded` lacks it (refresh not landed yet); drop it if the server has loaded it as not active. The result is local first, then server, deduped by id.
  - `sendCutoff(confirmedAts: string[], submittedAt: string | null): string | null`. The latest confirmed time, else `submittedAt`.

- [ ] **Step 1: Failing tests** in `compose-files.test.ts`:
  - `splitBySend`: after the cutoff → `since`, at or before → `sent`; a null cutoff → all in `since`.
  - `sendCutoff`: the latest of several; falls back to `submittedAt`; `null` when neither exists.
  - `mergeUploaded`: keeps a just-uploaded doc not yet on the server; keeps it when the server lists it as active (no duplicate); drops it when the server has it but superseded.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement `compose-files.ts` → PASS.
- [ ] **Step 4: Wire the compose form.**
  - The `צירוף קובץ מהמחשב` button sits above the lists: a hidden `<input type="file" multiple accept="image/*,application/pdf">`.
  - Each file POSTs `/api/claims/${claimId}/documents` with `type=auto`. While any upload is in flight, the send button is disabled.
  - On success, add the file to the local list labelled `docLabel(type) + " (חדש)"`, add its id to `picked`, show `ReplacedNote` when `replaced.length`, and call `router.refresh()`.
  - On a 413 or 415 or any other error, show the response `error` (or `C.uploadFailed`) inline and keep the form state.
  - Render `since` under `קבצים שנוספו לתיק אחרי השליחה` and `sent` inside a collapsed `<details>` titled `קבצים שכבר נשלחו`.
  - Add the new strings to `EMAIL_COPY`: `attachFromComputer`, `filesSinceSend`, `filesAlreadySent`, `newFileSuffix`, `uploadFailed: "העלאת הקובץ נכשלה"`.
- [ ] **Step 5: Verify:** `npx vitest run`, `npx tsc --noEmit -p .`, `npm run build` → all green.
- [ ] **Step 6: Manual check** (record it in the ledger). Run a local prod build on :3101 against dev, after 019 is applied there. On a sent test claim:
  - upload a `vehicle_reg` image from the compose form, and see it checked with the replaced note;
  - press `ביטול`, and see both licences listed;
  - see that the old file sits under `קבצים שכבר נשלחו`.
  - If 019 isn't applied in dev, say so and skip.
- [ ] **Step 7: Docs + commit.** In `docs/status.md`, add a breadcrumb that includes the migration-019 warning. In `docs/app-map.md`, add a line each for `active-documents.ts`, `replace.ts`, `compose-files.ts` and the restore route. Commit: `feat(compose): attach a file from the computer; files since the last submission`.
