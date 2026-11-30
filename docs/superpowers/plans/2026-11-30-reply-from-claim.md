# Reply to the Insurer from the Claim — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The clerk can reply to an email on the claim, or start a new one, from the claim timeline. She attaches files that are already on the claim. The email goes only to addresses already on the claim, threads correctly, and is recorded on the timeline. When she sends completions, the claim can move from `docs_requested` back to `sent`.

**Architecture:**
- A new route `POST /api/claims/[id]/emails/send` is thin I/O glue around a pure planner (`lib/email/compose-send.ts`).
- **Shared with `submission/send`:** attachment download and naming.
- **Shared with `PATCH /api/claims/[id]/handling`:** the handling transition.
- **Migration 018** stores the insurer's `Reply-To` and `References` at ingest. Reading them fails soft.
- **UI:** an inline compose form in `ClaimTimeline.tsx`.

**Tech Stack:** Next.js 16 (App Router; read `web/node_modules/next/dist/docs/` before writing route or page code), TypeScript, Supabase, Resend (`lib/email/provider.ts`), Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-reply-from-claim-design.md`. Read it first; this plan argues from it.

## Global Constraints

- **Code and copy:** English identifiers; Hebrew UI strings, all in `web/src/lib/email/copy.ts` (`EMAIL_COPY`); RTL. Hebrew is drawn in logical order and never reversed.
- **Recipients:** sends go only to an address **already on the claim**:
  - the `from_addr` or `reply_to` of an inbound row whose `kind` is not `business`;
  - any `to_addrs` of an outbound row;
  - the `submission_confirmed` event's `payload_json.recipient`.

  The server computes this set; client input is never trusted for it.
- **When sending is available:** only on a claim whose effective handling status is not null (it was already sent). A send never moves a claim to `sent`, except through the completions box.
- **Budget:** plain-text body only; an empty body is refused. The 20 MB limit (`OUTBOUND_MAX_BYTES`, `overBudget`) is shared with the submission send.
- **Reply subject:** `RE: <their subject>`.
  - Strip a leading `[OpenTik] `.
  - Do not add `RE:` when the subject already starts with `RE:`, `Re:`, `re:` or `השב:`.
  - Everything else is kept.
- **New subject:** `buildSubject(...)` from `lib/submission/subject.ts`, via `buildSubmission(src).submission.subject`.
- **Headers:**
  - `Message-ID: <{uuid}@{inboundDomain}>` on every send, stored on the outbound row as `message_id`.
  - Replies also carry `In-Reply-To: <their message_id>` and `References: <their references…> <their message_id>`.
- **Handled label:** a reply to a still-pending email sets `handled_as = "replied"` (`HANDLED_REPLIED`) with a compare-and-set on `handled_at is null`. The completions transition is applied **without** `email_id`.
- **Completions:**
  - The box is shown only when the effective status is `docs_requested` and at least one file is selected. It is pre-checked.
  - The server applies `docs_requested → sent` only under the same conditions.
- **Migration 018:**
  - `018_claim_email_reply_to.sql` adds `reply_to text` and `references text[]` to `claim_emails` and inserts `'018'` into `schema_migrations`. It is safe to re-run.
  - It is applied by hand in dev and prod. The PR adding it needs the `migration-applied-prod` label (migration-guard CI).
  - Every read of these columns fails soft.
- **Public repo:** no real addresses, phones or customer data in tests (use `@fnx.co.il` / `@garage.co.il` / `example.com`).
- **Line endings:** files are CRLF. Keep them CRLF.

## Review Focus

1. **Reply subject already prefixed.** `[OpenTik] RE:[זהירות מייל חיצוני] : …`, `Re: …` and `השב: …` must yield exactly one leading `RE:` and no `[OpenTik]`. Tested in Task 3.
2. **Recipient header with display names.** For example `"דנה" <Dana@FNX.co.il>`, or several addresses in `Reply-To`. The allowed set and the send compare lower-cased bare addresses. A multi-address `Reply-To` falls back to `From`. Tested in Tasks 1 and 3.
3. **Status changed since the form opened.** The clerk ticks completions, but the claim has already left `docs_requested` (another tab, a colleague). The email is still sent and recorded, the transition is skipped, and the response says so. It must never read as "not sent". Tested in Task 5.
4. **Documents from another claim, or a deleted document id.** The route returns 400 before anything is fetched or sent. Tested in Task 5.
5. **Double click on Send.** The button is disabled while a request is in flight, and the server refuses a second request with the same `idempotencyKey` for that claim within 10 minutes. Tested in Task 5 (server) and Task 7 (client).

---

### Task 1: Migration 018, storing `Reply-To` and `References` at ingest

**Files:**
- Create: `web/db/migrations/018_claim_email_reply_to.sql`
- Modify: `web/db/schema.sql` (the `claim_emails` table)
- Modify: `web/src/lib/email/types.ts`: `InboundEmail` gains `replyTo: string | null`
- Modify: `web/src/lib/email/provider.ts`, in the inbound adapter near line 89: `replyTo: headers["reply-to"]?.trim() || null`
- Modify: `web/src/lib/email/ingest.ts`, in the `insertEmail` object near line 115: `reply_to`, `references`
- Test: `web/src/lib/email/ingest.test.ts`

**Interfaces:**
- **Produces:** the columns `claim_emails.reply_to text` (a single bare address, lower-case, or null) and `claim_emails.references text[]` (or null).
- **Produces:** `export function singleReplyTo(header: string | null): string | null` in `web/src/lib/email/classify.ts`. It returns the bare lower-cased address only when the header holds exactly one valid address, and null otherwise.

- [ ] **Step 1: Write failing tests**
  - In `ingest.test.ts`, `it("stores the sender's Reply-To and References")`. An email with `replyTo: '"דנה" <Dana@FNX.co.il>'` and `references: ["<a@x>", "<b@x>"]` makes `insertEmail` receive `reply_to: "dana@fnx.co.il"` and `references: ["<a@x>", "<b@x>"]`.
  - `it("drops a multi-address Reply-To")`. `replyTo: "a@fnx.co.il, b@fnx.co.il"` gives `reply_to: null`.
  - Unit tests for `singleReplyTo`: null; `""`; one address with a display name; two addresses; `"not an address"`.
- [ ] **Step 2:** Run `npx vitest run src/lib/email/ingest.test.ts src/lib/email/email.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `singleReplyTo`, using `addressOf` and splitting on `,` outside quotes. Add the `InboundEmail.replyTo` field and fill it in the adapter. Write the two fields in ingest. `references` is `email.references.length ? email.references : null`.
- [ ] **Step 4:** Write the migration, following `017_claim_email_forward.sql`: a header comment (what, why, "safe to deploy before: the insert fails …"). Check what `store.insertEmail` does when a column is missing. If the insert would fail before 018 is applied, the store must retry without the two fields. Add that retry, with a test `it("still stores the email before migration 018")`.
- [ ] **Step 5:** Update `schema.sql`. Run `npx vitest run`. Expected: all pass.
- [ ] **Step 6: Commit:** `feat(email): store Reply-To and References on inbound mail (migration 018)`

### Task 2: Load `reply_to` and `references` softly

**Files:**
- Modify: `web/src/lib/email/load.ts`. Generalise `withForwardStatus` into one soft overlay for the late columns `forward_status`, `reply_to` and `references`, with one query, `.in("id", ids)`. On error it logs one hint naming 017/018 and returns the rows unchanged.
- Test: `web/src/lib/email/load.test.ts`
- Fixture updates in `timeline.test.ts` and `load.test.ts` (new fields default to null).

**Interfaces:**
- **Produces:** `EmailRow` gains `message_id: string | null` (added to the main SELECT, column from 013), `reply_to: string | null` and `references: string[] | null`.

- [ ] **Step 1:** In `load.test.ts`, `it("overlays reply_to and references")` and `it("leaves them null when the overlay query fails")`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep the existing forward-status tests passing.
- [ ] **Step 4:** Run `npx vitest run src/lib/email`. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(email): load reply_to/references with the soft overlay`

### Task 3: Pure planner `planClaimEmail`

**Files:**
- Create: `web/src/lib/email/compose-send.ts`
- Create: `web/src/lib/email/compose-send.test.ts`
- Modify: `web/src/lib/email/copy.ts`, adding the error strings below.

**Interfaces:**
- **Consumes:** `EmailRow` (Task 2), `SendPlan` and `SEND_ERROR` from `lib/email/send.ts`, `inboundAddress`, `addressOf`, `overBudget` and `OUTBOUND_MAX_BYTES`.
- **Produces:**

```ts
export type ReplySource = Pick<EmailRow, "id" | "direction" | "kind" | "from_addr" | "reply_to" | "subject" | "message_id" | "references">;
export type ClaimEmailMode = { reply: ReplySource } | { new: { recipient: string; subject: string } };
export type ClaimEmailPlan = SendPlan & { headers: Record<string, string>; messageId: string; inReplyTo: string | null };

export function allowedRecipients(
  emails: Pick<EmailRow, "direction" | "kind" | "from_addr" | "reply_to" | "to_addrs">[],
  confirmedRecipients: string[],
): Set<string>;                                   // lower-cased bare addresses
export function replySubject(subject: string): string;
export function replyRecipient(src: ReplySource): string; // reply_to ?? addressOf(from_addr)
export function planClaimEmail(input: {
  business: { name: string | null; claimsMailbox: string | null; inboundAlias: string | null };
  inboundDomain: string;
  mode: ClaimEmailMode;
  allowed: Set<string>;
  body: string;
  sizes: number[];
  newId: () => string;                            // uuid source, injected for tests
}): { error: string } | ClaimEmailPlan;
```

- **Errors.** `planClaimEmail` returns `SEND_ERROR.notEnabled` when the business has no alias. It returns these new copy strings:
  - `EMAIL_COPY.recipientNotOnClaim`: "אפשר לשלוח רק לכתובת שכבר מופיעה בתיק"
  - `EMAIL_COPY.emptyBody`: "יש לכתוב את תוכן ההודעה"

  It also returns `SEND_ERROR.tooLarge`, and refuses our inbound domain and the business mailbox exactly as `planSend` does.
- **From, Reply-To and CC** are identical to `planSend`. Extract `displayName` and the From formatting from `send.ts` into a shared exported helper; do not copy them.

- [ ] **Step 1: Write failing tests** (the spec's values are exact):
  - `replySubject`:
    - `"[OpenTik] RE:[זהירות מייל חיצוני] : הודעה — 6e7e3dc4"` gives `"RE:[זהירות מייל חיצוני] : הודעה — 6e7e3dc4"`.
    - `"Re: x"` gives `"Re: x"`.
    - `"השב: x"` gives `"השב: x"`.
    - `"x"` gives `"RE: x"`.
  - `replyRecipient` prefers `reply_to` over `from_addr`.
  - `allowedRecipients`:
    - It includes the insurer's `from_addr`/`reply_to`, outbound `to_addrs` and confirmed recipients.
    - It excludes `kind: "business"` senders.
    - It lower-cases everything.
  - `planClaimEmail`, reply mode:
    - `to` is the reply recipient.
    - `headers["In-Reply-To"]` is their `message_id`.
    - `headers["References"]` is `[...references, message_id].join(" ")`.
    - `headers["Message-ID"]` is `"<id-1@in.example.com>"` with `newId: () => "id-1"`.
    - `cc` is `["claims@garage.co.il"]`.
  - `planClaimEmail`, new mode: the subject is passed through, and there are no `In-Reply-To`/`References` headers.
  - Refusals: a recipient not in `allowed`, a whitespace-only body, the business mailbox, over budget (`sizes: [21 * 1024 * 1024]`).
- [ ] **Step 2:** Run `npx vitest run src/lib/email/compose-send.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS. Also run `src/lib/email/email.test.ts` so `planSend` is unchanged after the extraction.
- [ ] **Step 5: Commit:** `feat(email): planner for replies and new emails from a claim`

### Task 4: Extract the handling transition so two routes share it

**Files:**
- Create: `web/src/lib/handling/persist.ts`
- Modify: `web/src/app/api/claims/[id]/handling/route.ts`. Lines ~66–175 (from "The email this transition answers" through the engine run) move into `applyHandlingPlan`; the route calls it. No behaviour change.
- Test: `web/src/lib/handling/persist.test.ts`, with a fake service client in the style of `app/api/emails/[id]/assign/route.test.ts`.

**Interfaces:**
- **Produces:**

```ts
export async function applyHandlingPlan(
  svc: SupabaseClient,
  claim: { id: string; handling_status: string | null; checklist_state: Record<string, boolean> | null; claim_type: ClaimType; status: string; summary_json: unknown },
  plan: HandlingPlan,
  opts: { emailId: string | null },
): Promise<{ ok: true; status: string } | { ok: false; conflict: true } | { ok: false; error: unknown }>;
```

  `conflict` means the compare-and-set matched 0 rows. The route maps it to the existing 409 copy, and `error` to `serverError`.

- [ ] **Step 1:** Write `persist.test.ts`:
  - `it("updates with compare-and-set on the validated status and writes the event")`.
  - `it("reports a conflict when the status changed")`, where `count: 0` gives `{ ok: false, conflict: true }`.
  - `it("marks the answered email handled with the new status")`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Move the code. Keep the route's response shapes byte-for-byte.
- [ ] **Step 4:** Run `npx vitest run` and `npx tsc --noEmit`. Expected: all pass and clean.
- [ ] **Step 5: Commit:** `refactor(handling): share the transition write path`

### Task 5: Route `POST /api/claims/[id]/emails/send`

**Files:**
- Create: `web/src/app/api/claims/[id]/emails/send/route.ts`
- Create: `web/src/app/api/claims/[id]/emails/send/route.test.ts`
- Create: `web/src/lib/email/claim-files.ts`. Move `attachmentName` here from `submission/send/route.ts` and add `downloadClaimFiles(svc, items: { label: string; storagePath: string }[]): Promise<{ files: { filename: string; content: Uint8Array }[] } | { missing: true }>`. `submission/send` uses it too.
- Modify: `web/src/lib/email/provider.ts`. `OutgoingEmail.idempotencyKey?: string` is passed to Resend's idempotency option **if the installed SDK supports it** (check `node_modules/resend` types). Otherwise drop it and rely on the server-side check below.
- Modify: `web/src/lib/email/pending.ts`, adding `export const HANDLED_REPLIED = "replied";`.

**Interfaces:**
- **Consumes:**
  - `planClaimEmail`, `allowedRecipients` and `replyRecipient` (Task 3);
  - `applyHandlingPlan` (Task 4) with `planHandlingUpdate({ to: "sent", … })`;
  - `loadSubmissionSource` and `buildSubmission` (for the new-email subject);
  - `effectiveHandling`.
- **Body:** `{ replyTo?: string; recipient?: string; body: string; documentIds: string[]; completions?: boolean; idempotencyKey: string; confirmed: true }`
- **Responses:**
  - `200 { ok: true, emailId, completions: "applied" | "skipped" | "not_requested" }`
  - `400 { error }` for bad input, both or neither of `replyTo`/`recipient`, a refusal from the planner, a foreign document, or a never-sent claim (`EMAIL_COPY.notSentYet`: "אפשר לשלוח מיילים מהתיק רק אחרי שהתביעה נשלחה למבטחת")
  - `404` when the claim or `replyTo` email is not on this claim, outbound, or `kind = business`
  - `409 { error: EMAIL_COPY.duplicateSend }` when the same `idempotencyKey` was recorded on this claim within 10 minutes
  - `502 { error: sendFailed }`, with nothing recorded
  - `500 { error: sentNotRecorded, sent: true }`

**Order:**
1. Auth.
2. RLS-scoped claim read.
3. Agent row.
4. Emails on the claim (`loadClaimEmails`), and `submission_confirmed` events, to get the confirmed recipients.
5. Effective handling must be non-null.
6. Resolve `replyTo`.
7. Documents: `claim_documents` with `.eq("claim_id", id).in("id", documentIds)`. The count must equal `documentIds.length`.
8. Early plan (`sizes: []`).
9. **Duplicate check:** look for a `claim_events` row on this claim where `type = 'email_sent'`, `payload_json->>idempotency_key` equals the key, and it is less than 10 minutes old. If one exists, return 409. `claim_events.type` is unconstrained text. A truly concurrent double request can still pass; the client guard covers that.
10. Download.
11. Final plan.
12. `sendEmail`.
13. Insert the outbound row (`kind: "business"`, `provider_id`, `message_id`, `in_reply_to`, `from_addr`, `to_addrs`, `cc_addrs`, `subject`, `text_body`) and the event `{ type: "email_sent", payload_json: { idempotency_key, email_id } }`. The timeline ignores unknown event types; verify this in `buildTimeline`.
14. Mark the replied email handled (`HANDLED_REPLIED`, CAS on `handled_at is null`).
15. Completions: if `completions === true`, there are files, and the effective status is `docs_requested`, run `planHandlingUpdate` and `applyHandlingPlan` with `emailId: null`.
   - A `conflict` result gives `completions: "skipped"`. This is not an error, because the email was sent.

**Outbound attachments:** `claim_email_attachments` has no direction restriction. Insert rows pointing at the claim's existing `storage_path` (no copy), so the outbound bubble's attachment count is right.

- [ ] **Step 1: Write failing route tests**, using a fake service and provider in the style of `assign/route.test.ts`:
  - A reply: sends to `reply_to ?? from`, records the row with `message_id` and `in_reply_to`, and marks the email `handled_as: "replied"`.
  - New mode with a recipient not on the claim gives 400 `recipientNotOnClaim`, and `sendEmail` is not called.
  - A `documentIds` entry from another claim gives 400, and nothing is downloaded or sent.
  - `replyTo` naming an email on another claim gives 404.
  - Both `replyTo` and `recipient` give 400.
  - A never-sent claim gives 400 `notSentYet`.
  - Send throws: 502, and no row is inserted.
  - `completions: true` from `docs_requested` with files gives `"applied"`. From `sent`, it gives `"not_requested"` and the status is unchanged.
  - `completions: true` with a conflict from `applyHandlingPlan` gives 200 with `completions: "skipped"` (Review Focus 3).
  - The same `idempotencyKey` twice gives a second response of 409 with no second send (Review Focus 5).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `claim-files.ts` and switch `submission/send` to it. Run the existing submission tests. Expected: PASS.
- [ ] **Step 4:** Implement the route.
- [ ] **Step 5:** Run `npx vitest run`, `npx tsc --noEmit`. Expected: all pass.
- [ ] **Step 6: Commit:** `feat(email): send replies and new emails from a claim`

### Task 6: Show "answered" on a replied email

**Files:**
- Modify: `web/src/lib/email/pending.ts`. `canUnassign` also allows `HANDLED_REPLIED`; `emailTargets` is unchanged.
- Modify: `web/src/lib/email/copy.ts`, adding `handledReplied: "נענה"`.
- Modify: `web/src/app/dashboard/[id]/ClaimTimeline.tsx`. `handledNote` shows `C.handledReplied` for `HANDLED_REPLIED`.
- Test: `web/src/lib/email/pending.test.ts`

- [ ] **Step 1:** Test `canUnassign({ direction: "inbound", handled_as: "replied" })`, which is `true`, and `isPendingEmail` with `handled_at` set and `handled_as: "replied"`, which is `false`.
- [ ] **Step 2:** Run, implement, run. Expected: PASS.
- [ ] **Step 3: Commit:** `feat(email): mark replied emails "נענה"`

### Task 7: Compose UI in the timeline

**Files:**
- Create: `web/src/app/dashboard/[id]/ComposeEmail.tsx` (client component)
- Modify: `web/src/app/dashboard/[id]/ClaimTimeline.tsx`. It gains:
  - a "השב" button on inbound non-`ours` bubbles (normal, auto and handled), shown only when `handlingEffective` is set;
  - a "מייל חדש" button in the header;
  - new props `documents` and `recipients`.
- Modify: `web/src/app/dashboard/[id]/page.tsx`, at both `<ClaimTimeline` call sites (~lines 592 and 678). Pass:
  - `documents`: `{ id, label, sizeBytes | null }[]`, with the label from the same mapping the claim's documents panel uses (find it; do not add a second map);
  - `recipients`: `[...allowedRecipients(claimEmails, confirmedRecipients)]`;
  - `defaultRecipient`: the latest outbound `to_addrs[0]`, otherwise the confirmed recipient, otherwise null.
- Modify: `web/src/lib/email/copy.ts`, adding:
  - `reply: "השב"`
  - `newEmail: "מייל חדש למבטחת"`
  - `replyTo: (who: string) => \`השבה ל${who}\``
  - `filesFromClaim: "קבצים מהתיק:"`
  - `completionsSent: "ההשלמות נשלחו — להחזיר ל\"נשלחה למבטחת\""`
  - `send: "שליחה"`
  - `sending: "שולח…"`
  - `overBudgetWarn: "הקבצים שנבחרו גדולים מ־20MB"`
  - `completionsSkipped: "המייל נשלח, אבל הסטטוס השתנה בינתיים ולא עודכן"`

**Interfaces:**
- **Consumes:** the route from Task 5.
- **Produces:**

```tsx
export default function ComposeEmail(props: {
  claimId: string;
  mode: { replyTo: { emailId: string; to: string; subject: string } } | { new: { recipients: string[]; defaultRecipient: string | null } };
  documents: { id: string; label: string; sizeBytes: number | null }[];
  showCompletions: boolean;          // handlingEffective === "docs_requested"
  ccLabel: string | null;            // business mailbox, for "עותק ל:"
  onClose: () => void;
}): JSX.Element;
```

**Behaviour:**
- A uuid `idempotencyKey` is created when the form opens.
- Send is disabled while sending or while the body is empty.
- The completions checkbox shows only if `showCompletions` is true and at least one file is selected. It is pre-checked.
- A size warning shows past 20 MB.
- On 200: `router.refresh()`, then close. If `completions === "skipped"`, show `completionsSkipped` instead of closing silently.
- On an error: show the server's error inline.

- [ ] **Step 1:** Implement. Read `node_modules/next/dist/docs/` for client components and `router.refresh` in v16 first.
- [ ] **Step 2:** Run `npx tsc --noEmit` and `npx next build`. Expected: clean and green.
- [ ] **Step 3: Browser verification on dev**, using the worktree dev server per `claims-worktree-dev-server` memory:
  - Seed or pick a sent claim with an inbound insurer email.
  - Reply with one file from `docs_requested`, box ticked.
  - Confirm the outbound bubble ("שלחנו ל…"), "נענה" on the replied email, the status back to "נשלחה למבטחת", and no pending badge.
  - Double-click Send and confirm only one request is made (Review Focus 5, client side).
  - Take a screenshot.
- [ ] **Step 4: Commit:** `feat(dashboard): reply and new email from the claim timeline`

### Task 8: Docs and handoff

**Files:**
- Modify: `docs/status.md`. Add the entry, and the promote checklist line **"apply 018 in dev and prod"**.
- Modify: `docs/app-map.md`. Add the new route and `lib/email/compose-send.ts`.
- Modify: `docs/architecture.md`, only if it lists `claim_emails` columns (add `reply_to` and `references`).

- [ ] **Step 1:** Edit the docs.
- [ ] **Step 2:** Run the full gate: `npx vitest run`, `npx tsc --noEmit`, `npx next build`. Paste the output into the PR.
- [ ] **Step 3: Commit:** `docs: reply from claim`. Open a PR with `--base main`. The body states that **migration 018 must be applied by hand in dev and prod** before adding the `migration-applied-prod` label.
