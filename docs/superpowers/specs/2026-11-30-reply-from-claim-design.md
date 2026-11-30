# Reply to the insurer from the claim — design

**Date:** 2026-11-30 · **Status:** draft, pending approval
**Builds on:** `2026-11-15-email-relay-phase1-design.md` (sending), `2026-11-22-insurer-email-actions-design.md` (pending emails, handling), `2026-11-28-email-timeline-design.md` (timeline).
**Amends:** relay phase 1 "Global rule": the system still sends only to an insurer address the clerk confirmed and to the business's own `claims_mailbox`. This feature adds sends; it does not widen the rule.

## Intent

After the first submission, the clerk (פקידה) still has to answer the insurer: send the documents they asked for, answer a question, or nudge them. Today the system can send only the first submission. Everything after it goes through her own mailbox, outside the system.

That gap caused a real loss on 2026-11-30 (pilot garage). The insurer replied only to our address, and we copied the reply to the garage mailbox. The clerk answered that copy with the vehicle license the settlement was waiting for. The answer reached only us, and the insurer never got it. PR #171 fixed the copy's Reply-To, but the underlying issue remains: the clerk's work leaves the system at exactly the moment it matters.

The goal is for the clerk to work from the claim. She answers the insurer from the timeline with files already on the claim, and every send is recorded on the claim.

Deliverability from our domain is **not** a concern here: insurers already reply to it, so replies inside their own thread are fine (user, 2026-11-30).

## Goals

1. **Reply** to any insurer email on the claim timeline. This is the main case.
   - **To:** that email's sender.
   - **CC:** the business mailbox.
   - **Threaded:** `RE:` subject, `In-Reply-To` and `References` headers.
2. **New email** to the insurer from the claim. This is the secondary case: the insurer asked for something by phone, or the clerk is sending a reminder.
3. Attach files that are already on the claim.
4. Every send appears on the timeline as an outbound bubble and restarts the insurer-wait counter.
5. **Completions → status.** When the claim is in `docs_requested` and the send has attachments, a pre-checked box moves the claim back to `sent` ("ההשלמות נשלחו"). The clerk can untick it.
6. Replying to a **pending** inbound email marks that email handled.

## Non-goals

- **"Reply all"** to the insurer's other recipients. Possible later.
- **Uploading a file inside the compose form.** New files go through the claim's existing upload first, then appear in the picker.
- **AI drafting** or AI reading of inbound mail. The phase-1 non-goal stands.
- **Sending to an address that is not already on the claim.** See "Recipient rule" below.
- **Changing the first-submission flow.** `submission/send` keeps its own route.
- **Rich text or HTML bodies.** Plain text only, as in every send today.

## Anti-goals (a failure even if it "works")

- A send whose recipient the clerk did not see and confirm.
- A send that is not recorded on the claim. That is the exact failure we are fixing.
- A double send caused by a retry or double click.
- An insurer reply to our send that lands in the unmatched inbox instead of on the claim.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **New route `POST /api/claims/[id]/emails/send` (reply + new), sharing helpers with `submission/send`** | One new route and one pure planner. It reuses the attachment download, size budget, `sendEmail` and outbound recording. | **Chosen** |
| Extend `submission/send` | That route is built around "send once, mark sent", including a 409 on a second send. Adding replies means bypassing that guard everywhere. | Rejected |
| `mailto:` link that opens the clerk's mail client | Cannot attach claim files and is not recorded on the claim. It is today's problem with a button on it. | Rejected |

## Design

### 1. Pure planner: `planClaimEmail()` in `lib/email/compose-send.ts` (new)

**Input:**
- `business`: `{ name, claimsMailbox, inboundAlias }`
- `inboundDomain`
- `mode`: either `{ reply: { to, subject, messageId, references } }` (from the stored inbound row) or `{ new: { recipient, claimShortId } }`
- `body`
- `sizes`

**Output:** either `{ error }` or `SendPlan & { headers }`. The checks run in this order:

- **Recipient rules.** These are the same as `planSend`: a valid address, not our inbound domain, not the business mailbox.
  - **Reply:** the recipient is the stored sender of the replied-to email, never taken from client input.
  - **New:** the recipient is client-supplied and must pass `validRecipient` and the same rules.
  - **Both modes:** the recipient must also pass the claim's **recipient rule** (see the decisions section). `planSend` enforces no insurer-domain rule, so this rule is the restriction.
- **Subject.**
  - **Reply:** `RE: <their subject>`, unless it already starts with `RE:`/`Re:`/`השב:`. Strip our own `[OpenTik] ` prefix. Keep everything else, including their CRM tag and our 8-hex short id.
  - **New:** `buildSubject(claim)`, the submission subject builder. It ends with the claim's short id, so the insurer's answer matches by `subject_id`.
- **Headers.**
  - `Message-ID: <uuid@{inboundDomain}>`, generated here.
  - **Reply only:** `In-Reply-To: <their message_id>` and `References: <their references…> <their message_id>`.
- **From / Reply-To / CC:** exactly as `planSend`. From is the business name at our alias, Reply-To is our alias, CC is the business mailbox.
- **Body:** client text, trimmed. An empty body is an error.
- **Size:** 20 MB via `overBudget`. Over budget returns the existing `tooLarge` copy.

**Threading on our side:** the generated `Message-ID` is stored on the outbound row (`message_id`). `MatchCandidates.claimByMessageId` must include outbound rows; **builder: verify the loader does.** With that, an insurer reply that drops the short id from the subject still matches by `thread`.

### 2. Route: `POST /api/claims/[id]/emails/send`

**Body:** `{ replyTo?: emailId, recipient?: string, body: string, documentIds: string[], completions?: boolean, confirmed: true }`

- `replyTo` (a reply) and `recipient` (a new email) are mutually exclusive.
- `confirmed: true` is required, as in `submission/send`.

**Steps, in order (cheap refusals first, no bytes fetched):**

1. **Auth and load.**
   - Load the claim RLS-scoped, so another business's claim reads as 404.
   - Load the agent row (`name, claims_mailbox, inbound_alias`), as in `submission/send`.
   - **Reply only:** load the inbound row by `replyTo`. It must be on this claim, `direction = inbound`, and not `kind = business`. Use it for the sender, subject, `message_id` and references.
2. **Plan.** Run the early plan with `sizes: []`.
3. **Resolve documents.** Every `documentIds` entry must belong to this claim.
4. **Download and send.**
   - Download the files with the shared `attachmentName()` helper, extracted from `submission/send`.
   - Plan again with real sizes, then call `sendEmail`.
   - **Send failure:** nothing is recorded, and the route returns 502 with `sendFailed`.
5. **After a successful send.** Failures from here on are reported but never read as "not sent":
   - Insert the outbound `claim_emails` row: `kind: business`, `provider_id`, `message_id`, `in_reply_to`, `from_addr`, `to_addrs`, `cc_addrs`, `subject`, `text_body`.
   - Insert attachment rows only if `claim_email_attachments` supports outbound. **Builder: check.** If not, record the filenames in the body footer or skip them; outbound rows show a count today.
   - **Reply to a still-pending email:** mark it handled with `handled_as = "replied"`, using compare-and-set on `handled_at is null`, the same pattern as `PATCH /api/emails/[id]/handled`.
     - `"replied"` is a new `handled_as` value. **Builder: check whether a DB constraint limits `handled_as`.** If one does, this needs a migration. Prefer no migration: use `"none"` plus a timeline label derived from "an outbound reply with `in_reply_to` = this message exists".
   - **`completions === true` and the effective handling is `docs_requested`:** apply the `docs_requested → sent` transition through the same code path `PATCH /api/claims/[id]/handling` uses (event row, `handling_changed`). Do not write a second implementation.
   - Return `{ ok: true, emailId }`. If the row insert failed, return `{ error: sentNotRecorded, sent: true }`, as `submission/send` does.

**Double send:**
- **Client:** the button is disabled while the request is in flight.
- **Server:** the route accepts an `idempotencyKey`, a client-generated uuid per open form, and passes it to the provider's idempotency key if supported. **Builder: check Resend support.** Without provider support, accept the small risk and rely on the client guard.

### 3. UI: compose form in `ClaimTimeline.tsx`

- **"השב" (Reply)** sits on every inbound insurer bubble: normal, auto and handled alike. It is not shown on `ours` (business replies) or on outbound bubbles.
- **"מייל חדש למבטחת" (New email)** sits in the timeline header. Its recipient defaults to the `to_addrs[0]` of the latest outbound row and is editable.
- **The form opens inline**, under the bubble for a reply or at the bottom for a new email:

```
┌ השבה למבטחת (claims@insurer.example.com) ─────┐
│ RE: …רכב 12345678 CRM:0000000000000       │
│ ┌───────────────────────────────────────┐ │
│ │ (body)                                │ │
│ └───────────────────────────────────────┘ │
│ קבצים מהתיק: ☐ רישיון רכב  ☐ תמונות נזק … │
│ ☑ ההשלמות נשלחו — להחזיר ל"נשלחה למבטחת"  │  ← only in docs_requested, only with files
│ עותק ל: office@garage.example.com        [שליחה]   │
└───────────────────────────────────────────┘
```

- **Before sending:**
  - The recipient is always visible.
  - Send is disabled while the body is empty.
  - A running total of the selected file sizes warns past 20 MB.
- **After sending:** refresh. The new outbound bubble appears, the pending badge clears and the status updates.
- **Copy:** all strings go in `lib/email/copy.ts`, in Hebrew.

### 4. Timeline

- **No model change for outbound rows**; they render as today.
- **Optional:** on a handled inbound email that has an outbound reply, the handled note reads "נענה" (answered) instead of "אין שינוי בסטטוס".

## Constraints

- **Repo rules:** Next.js 16 (read `node_modules/next/dist/docs/` before writing route or page code), English identifiers, Hebrew UI strings, RTL.
- **Public repo:** no customer data in tests or fixtures.
- **Migrations:** none expected. If the `handled_as` constraint or outbound attachments force one, it is `018_*.sql`. It must be applied by hand in dev and prod and called out in the PR, because the migration-guard check needs the `migration-applied-prod` label.
- **Soft-fail:** every read of a column added after 013 stays soft, following the existing pattern.

## Testing

**Vitest:**
- `planClaimEmail` cases:
  - Reply subject, including `RE:` dedupe and stripping `[OpenTik]`.
  - Headers.
  - Recipient refusals: our domain, the business mailbox, invalid.
  - A new email's subject carries the short id.
  - Empty body.
  - Over budget.
- Route tests in the style of `assign/route.test.ts`:
  - A reply to an email on another claim gives 404.
  - Reply mode and new mode are rejected together.
  - Send failure records nothing.
  - Success records the row, marks the email handled, and applies the completions transition only from `docs_requested`.
- Matching: an insurer reply whose `In-Reply-To` is our generated Message-ID matches by `thread`.

**Browser:** a seeded claim in dev. Reply with a file from `docs_requested` with the box ticked. Check the bubble, the status and the cleared pending badge, and that a real mailbox receives a threaded message.

## Left to the builder

These are marked **Builder** above:
- whether `claimByMessageId` includes outbound rows;
- whether `claim_email_attachments` supports outbound rows;
- the `handled_as` constraint;
- Resend idempotency and custom `Message-ID` support. Check that the header is honoured; if Resend overrides it, store the `Message-ID` Resend returns or reports instead.

Also left to the builder: the file-picker layout and the exact Hebrew copy beyond the strings above.

## Decisions from the builder check (2026-11-30)

The calls below are marked *(call)*: the author decided them, and the user can override any of them.

- **When sending is available** *(call)*. Both modes are offered only on a claim that has already been sent, meaning the effective handling status is not null. Before that, the first submission is the only send. A send never moves a claim to `sent` except through the completions box.
- **Reply address and threading data (migration 018)** *(call)*. Migration 018 adds `reply_to text` and `references text[]` to `claim_emails`, filled at ingest.
  - A reply goes to the insurer's `Reply-To` when it is a single valid address, and to `From` otherwise. A portal that sends from a no-reply address would otherwise swallow the answer, which is the 2026-11-30 failure again.
  - `References` is built from the stored chain plus their `message_id`.
  - Reads are soft. Rows from before 018 fall back to `From` and `in_reply_to + message_id`.
  - The migration is applied by hand in dev and prod, and the PR needs the `migration-applied-prod` label.
- **The `handled_as` value** *(call)*. A reply writes `"replied"`. There is no DB constraint, so no migration is needed. `(email, handled_as)` is the labelled dataset for a later "propose the status" step, and `"replied"` means "no label": it records what the clerk did, not what the email said. The completions transition is applied without `email_id`, so it does not relabel the email.
- **Default recipient for a new email** *(call)*. Use the `to_addrs[0]` of the latest outbound row. If there is none (the claim was confirmed as sent manually), use the recipient in the `submission_confirmed` event. Otherwise leave it empty. The field is always visible and editable, and sending is the clerk's confirmation of it.
- **Recipient rule** *(user, 2026-11-30)*. A reply or a new email may go only to an address **already on the claim**:
  - the `from_addr` or `reply_to` of an inbound row on the claim, except `kind = business`;
  - any address in the `to_addrs` of an outbound row on the claim;
  - the recipient in the claim's `submission_confirmed` event.

  This covers insurer handlers and also appraisers or lawyers who wrote on the claim, but it rules out a mistyped address. The route computes the allowed set server-side, and the planner receives it. The new-email recipient field is a picker over that set, not free text. The Reply button shows on every inbound bubble whose sender is in the set, which means every non-business inbound row.
