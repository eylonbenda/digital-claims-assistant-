# Insurer email analysis — design

Status: **draft, awaiting approval** · 2026-12-02

## Intent

The longer-term idea is a personal AI assistant for the clerk (the פקידה who works claims day to day) inside the app. The first slice is the part where a language model does something the app cannot do today: **read an incoming insurer email and propose what it means for the claim.**

Today an inbound insurer email lands in `claim_emails`, is matched to a claim, and shows in the claim timeline as "waiting for you" (`isPendingEmail`). The clerk reads it, then picks a handling status from the buttons under it (`EmailActions` → `HandlingDialog`) or marks it "changes nothing" (`PATCH /api/emails/[id]/handled`). Each status has required inputs (`requirementFor` / `REQUIREMENT_ERROR`): what was asked for (`docs_requested`, `appeal`), an evidence document (`paid`, `partial_paid`, `rejected`), lawyer details (`legal`). The dialog pre-fills the "what was asked" note with `prefillNote(body)`: the sender's own text (`requestText`: no quoted history, footer, greeting or signature), clipped to 300 characters. Everything else is manual reading.

Insurer content mostly arrives **in the email body**, not in attachments (the user confirmed this from the pilot on 2026-12-02).

**Why:** this saves the clerk from reading every email closely and turning it into a status plus a list of what was asked, and it makes the claim's state more accurate (fewer emails left pending, fewer wrong statuses). It is also the first building block of the assistant: the same "what does the system know about this claim" layer will feed a chat later.

## Goals

- For each inbound insurer email on a claim, an **AI proposal** waits under it by the time the clerk opens the claim. The proposal holds:
  - a target handling status, or "changes nothing";
  - the inputs that status needs, filled in where the body states them (the list of requested items, the paid amount, the rejection reason, lawyer details);
  - a one-line Hebrew summary.
- One click on the proposal opens the existing `HandlingDialog` pre-filled from it. The clerk edits if needed and confirms. Applying goes through the existing route and `applyHandlingPlan`, with no new write path into the claim.
- Measure how often the clerk accepts the proposal unchanged, so we know whether to go further (auto-apply, reply drafts).

## Non-goals (v1)

- Reading attachments (PDF/images). If the body only says the content is attached ("מצ"ב מכתבנו"), the proposal says so and proposes nothing else.
- Auto-applying anything. Every change is confirmed by the clerk.
- Drafting replies to the insurer or messages to the claimant.
- Matching unassigned emails to claims (the inbox stays manual).
- The global chat. It comes later and reuses this layer.
- Inbound mail that the timeline does not treat as waiting for the clerk (see Trigger: eligibility follows `isPendingEmail`, not `kind`).

## Anti-goals

- **A proposal that is wrong and looks authoritative.** A wrong status or a made-up amount that the clerk confirms without reading is worse than no proposal. Every proposed figure must be traceable to the body, and the UI shows the source line.
- **A new place the clerk has to remember to visit.** The proposal lives on the email card she already handles, not on a separate panel or page. (The morning brief lost to a flat list for exactly this reason.)
- **Sending more personal data than the decision needs.** The prompt carries the email text and the claim's track and status, nothing else.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Analyze at ingest, in the background after the inbound webhook stores the email; the proposal is stored and waiting. | Zero wait and zero extra clicks. Pays for analyzing emails nobody opens, which is negligible at pilot volume. |
| B | Analyze on a button ("נתח מייל"). | No background work. But it adds the click that the brief experience says the clerk won't make. |
| C | Analyze on first view of the claim (like `warmAnalysis`). | The clerk sees "analyzing…" exactly when she wants to work. Still needs storage, so it saves nothing over A. |

The user picked **A**.

## Design

### Trigger

- **Eligibility (builder-check call):** an email is analyzed if it is inbound, on a claim, not an auto-reply, and would count as pending by `isPendingEmail`. Eligibility does **not** depend on `kind`. `isPendingEmail` deliberately counts a business forwarding the insurer's reply ("Fwd:", `kind = 'business'`) and mail from insurer domains missing from `insurerDomains()` (`kind = 'other'`), and those need proposals too. The prompt states that the email may be a forward.
- **Emails before the claim was sent** (effective handling `null`): `emailTargets(null)` offers no status, so the email is skipped. Nothing to propose.
- **`/api/inbound/email`:** when `ingestInbound` returns `outcome: "stored"` with a `claimId` and the email is eligible, schedule the analysis with `after()`. The webhook's status-code contract is unchanged. Analysis must never affect the response (a failure there must not cause a provider retry).
- **`POST /api/emails/[id]/assign`:** when the clerk files an unassigned inbound email on a claim, schedule the same analysis. These are the emails a human already judged to be about the claim.
- Skip auto-replies (`isAutoEmail`) and emails already handled.
- **Idempotent per (email, status analyzed from):** the event records `from_status`. If a proposal already exists for this `email_id` and the claim's current effective status, don't call the model again. This covers redelivery and re-assignment.
- **Stale proposals are re-analyzed lazily (builder-check call):** when the claim page renders a still-pending, eligible email whose newest proposal was made from a different status, it schedules a fresh analysis with `after()` (as `warmAnalysis` does). The render itself never calls the model, and the new proposal appears on the next view.

### Storage: `claim_events`, no migration

Follow the appraiser-amounts precedent (`lib/demand/appraiser-suggestion.ts`: `EV_EXTRACTED` / `EV_RESOLVED` events on `claim_events`).

- `type = 'insurer_email_analyzed'`
- `payload_json = { email_id, from_status, model, proposal }`

On read, take the newest event per `email_id`. Showing it requires all of these:

- the email is still pending (`handled_at is null`);
- the email is still on this claim;
- the proposed target is still legal from the claim's **current** effective status (`canTransition` / `emailTargets`). An unreassigned email that has become stale is not shown.

No migration means nothing to paste into dev/prod. The only new data is rows in an existing table.

### Model call

- New module `web/src/lib/ai/email-proposal.ts` (pure parts separate from I/O, like `brief/`).
- Model: `CLAIMS_MODEL` via `getAnthropic()`, structured output (`output_config.format` `json_schema`), same as `analyze.ts`. Model and SDK specifics are checked against the `claude-api` skill when building, not assumed.
- **Input:**
  - `requestText(body)`: the sender's own text, without quoted history, footer or signature. If that is empty, the full body, clipped.
  - subject;
  - the claim's `claim_type`;
  - the current effective handling status;
  - the list of statuses legal from it;
  - the attachment file names, if any (names only, as a hint that content is attached).
  - No claimant name, phone, ID or plate.
- **Output schema (sketch):**
  - `target`: one of the legal statuses, or `"none"`, or `"unclear"`;
  - `summary_he`: one line;
  - `requested_items[]`: short Hebrew strings, for `docs_requested`;
  - `payment_amount`: number, or null. This is **the payment this email reports**, not a cumulative total;
  - `rejection_reason`: string, or null;
  - `lawyer`: `{name, phone?, email?}`, or null;
  - `content_in_attachment`: boolean;
  - `evidence`: for each filled field, the body line it came from.
- **Validation** (pure, unit-tested, in the spirit of `sanitizeSignals`):
  - An illegal or unknown target → `unclear`.
  - Amounts go through `parseAmount`, and must appear literally in the body (same digits, ignoring separators) or are dropped.
  - Fields that don't belong to the target are dropped.
  - Strings are clipped.

### UI: on the pending email card in `ClaimTimeline`

Above the existing `EmailActions` row, a proposal strip:

- **`docs_requested`, `paid`, etc.:** "הצעה: {HANDLING_LABEL[target]}" + summary + the filled fields (requested items as a short list, the amount, the reason). A primary button **"אישור ועדכון"** opens `HandlingDialog` with `initialTarget = target`. The dialog's inputs are pre-filled from the proposal: the note is the requested items joined (instead of `prefillNote(body)`), plus the amount and the lawyer. The existing buttons stay, so the clerk can pick another status.
- **`none`:** "נראה שהמייל לא משנה את מצב התביעה", and the existing "לא משנה כלום" action gets the emphasis.
- **`unclear`, or `content_in_attachment`:** a quiet line ("התוכן בקובץ המצורף" / "לא ברור מה המבטחת מבקשת"). No proposal, everything as today.
- **No proposal yet, or analysis failed:** nothing shows. The card is exactly today's card.
- **Money (builder-check call):** the dialog's paid field is the claim's *cumulative* paid total (it starts from `paidSoFar` and goes to `/amounts` as `paid_amount`). The pre-fill is `paidSoFar + payment_amount`. Beside it, the dialog states both figures ("בתשלום הזה: X · סה"כ ששולם: Y") so the clerk sees how the total was computed.
- **Rejection reason (builder-check call):** `rejected` takes no note today. The extracted reason is pre-filled into the dialog's `note`, which `planHandlingUpdate` keeps in the `handling_changed` payload for any target. No new field.
- Hebrew copy lives with the email copy (`lib/email/copy.ts`). `HandlingDialog` gets an optional `prefill` prop. Its validation is unchanged.

### Evidence documents

`paid`, `partial_paid` and `rejected` require a `payment_notice` / `rejection_letter` document on the claim. The dialog already offers the email's attachments as that evidence. **When the content is only in the body, there is nothing to attach**, and the clerk is blocked as she is today. See the open question below.

### Measuring

No extra writes. Acceptance is derived by comparing the proposal event with what happened to the email:

- `handled_as === proposal.target` → accepted;
- a different status or `none` → overridden;
- proposal `unclear` → abstained.

Whether the pre-filled fields were edited is decided **in the dialog**, by comparing what is submitted with the proposal. The dialog sends `proposal: { email_id, edited: boolean }` to `PATCH /api/claims/[id]/handling`. The route passes it to `planHandlingUpdate`, which adds it to the `handling_changed` payload. That is a small change to the dialog, the route and the planner. Amount edits go through the separate `/amounts` call, so they count toward `edited` on the client side. A small query (documented in the spec PR or `docs/`) gives the rate per business. This is the gate for any later auto-apply, as the skip rate is for outbound.

Acceptance per business. It uses the **latest** analysis of each email; an email re-analyzed after a status change has one event per `from_status`, so counting every event would double-count:

```sql
with latest as (
  select distinct on (ev.payload_json->>'email_id')
         ev.claim_id, (ev.payload_json->>'email_id')::uuid as email_id,
         ev.payload_json->'proposal'->>'target' as target
  from claim_events ev
  where ev.type = 'insurer_email_analyzed'
  order by ev.payload_json->>'email_id', ev.created_at desc
)
select c.agent_id,
       count(*) filter (where e.handled_as = l.target) as accepted,
       count(*) filter (where e.handled_as is not null and e.handled_as <> l.target and l.target <> 'unclear') as overridden,
       count(*) filter (where l.target = 'unclear') as abstained,
       count(*) filter (where e.handled_as is null) as still_pending
from latest l
join claim_emails e on e.id = l.email_id
join claims c on c.id = l.claim_id
group by c.agent_id;
```

Edits: `handling_changed` events with `payload_json->'proposal'->>'edited' = 'true'` (the clerk changed the pre-filled fields before applying).

### Delta from the plan (as built)

- **No `lawyer` field.** `legal` and `appeal` are never proposed (`PROPOSABLE` = `docs_requested`, `approved_awaiting_payment`, `partial_paid`, `paid`, `rejected`); a lawyer's details or an appeal are the clerk's call, not something an insurer email states reliably.
- Output field names as built: `summary` (not `summary_he`) and `sourceLines` (the body lines the proposal relies on, instead of per-field evidence). Code: `web/src/lib/email/proposal.ts`, `web/src/lib/ai/email-proposal.ts`, `web/src/lib/email/propose-run.ts`, `web/src/lib/email/proposal-view.ts`.

### Feature flag and privacy

- `INSURER_EMAIL_AI=1` enables the trigger. Off by default; on in Preview/dev.
- **Production stays off until the privacy notice names Anthropic as a sub-processor.** This is a new flow of personal data to an AI provider (see the parked privacy item). With the flag off, the UI shows nothing new.
- Failures (no API key, model error, schema mismatch) are reported through `reportError` and produce no event. The card stays as today.

### Testing

- Unit tests for the validator and for the read-side "is this proposal still showable" function.
- Prompt fixtures are **synthetic** insurer emails written for the tests. The repo is public, so real pilot emails never go into git. A local, uncommitted eval over a few real prod bodies is fine for tuning.
- No test for the I/O wrapper, matching `brief/` and `load.ts`.

## Left to the builder

- Exact prompt wording and schema field names.
- How the proposal strip looks, within the existing card styles.
- Where the read-side selector lives (`lib/email/` vs `lib/ai/`).
- Whether the `assign` trigger shares code with the inbound one via a small `scheduleEmailProposal(emailId)` helper (expected).

## Deferred decision: body-only evidence

When a payment or rejection is stated only in the email body, the evidence-document requirement (`payment_notice` / `rejection_letter`) blocks the status, so the clerk must upload something. Whether the email itself should count as that evidence is **deferred**: as of 2026-12-02 the pilot has not yet had a paid or rejected claim, so there is no real email to decide from.

**v1 behavior:** the requirement stays as it is.
- Proposals for `paid`, `partial_paid` and `rejected` are still shown, with the summary and the pre-filled amount or reason.
- When the claim has no evidence document and the email has no attachment, the strip says so up front ("יש לצרף הודעת תשלום לפני העדכון"), so the clerk doesn't discover it only at the dialog's error.

**Revisit** at the first real paid or rejected insurer email in the pilot: look at what that email actually contains, then decide.
