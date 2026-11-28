# Claim email timeline — design

**Date:** 2026-11-28 · **Status:** draft, awaiting approval
**Builds on:** [2026-11-15 email relay](2026-11-15-email-relay-phase1-design.md), [2026-11-22 insurer email actions](2026-11-22-insurer-email-actions-design.md)

## Intent

A pilot garage's פקידה missed an insurer reply on a sent claim. The `[OpenTik]` copy reached her mailbox and the claim got the "מייל חדש" badge, and she still didn't notice. Two things in the product made that easy:

1. **On the claims list**, an unhandled insurer email never turns on the "צריך אותך" red dot, and the "מייל חדש" badge expires after 24h (`FRESH_MS` in `lib/dashboard/compose.ts`). From day two the claim looks like any other sent claim.
2. **On the claim page**, correspondence sits at the bottom of the סקירה tab, below three checklist panels, the drop zone, milestones and notes. It renders as a flat newest-first list of identical-looking cards with the long correlation subject as the title and a raw address as the sender. An email still waiting for her is distinguishable only by the action row at its foot.

This change makes the claim's correspondence read as **one story** — what we sent, what came back, how long it's been, what changed — and makes "an email is waiting for you" impossible to miss, on the claim and on the list.

The visual direction was chosen from three mockups (cards / chat-style timeline / Outlook-style list + reading pane): **the chat-style timeline**.

## Goals

- On a sent claim, the claim page leads with a chronological timeline (oldest → newest) that interleaves emails and handling-status events, with gap markers showing how long the claim waited.
- An inbound email still waiting for the clerk is visually distinct (highlighted bubble + "ממתין לטיפול" badge), keeps today's action row, and is counted in the timeline header.
- **Automatic replies are not counted as waiting.** An insurer's auto-reply ("פנייתך התקבלה") is shown in the timeline, muted, and never lights up a pending badge, the red dot or the cockpit's next action.
- The sender is shown as the insurer's name, not a raw address, wherever that can be determined.
- Quoted reply history is folded away so the bubble shows what the insurer actually wrote.
- On the claims list, a claim with a waiting email shows the red dot and keeps the "מייל חדש" badge until the email is handled.
- The inbox (`/dashboard/inbox`) gets the same card improvements (sender name, folded quote). It stays a list.

## Non-goals

- No push / SMS / WhatsApp notifications (discussed and parked 2026-11-28).
- No inbox dismiss ("not relevant") action and no suggested-claim on assign — next round; dismiss needs a migration.
- No replying from inside the app.
- No AI reading of email content.
- **No body/subject keyword detection of "received, we're handling it" mail.** A human-written acknowledgement without auto-reply headers stays pending and is cleared with one click ("אין שינוי בסטטוס"). A keyword false positive would silently hide a real request ("פנייתך התקבלה… נבקש להשלים רישיון") — exactly the failure this change exists to fix.

## Anti-goals

- A claim with a real waiting insurer email that shows no pending signal anywhere.
- An auto-reply that makes a claim look like it needs her.

## Approaches considered

1. **Pure timeline builder over existing data (chosen).** `claim_emails` + `claim_events` (`submission_confirmed`, `handling_changed`) already hold everything. A pure `buildTimeline` merges them and computes gap markers; a new component renders it. No migration, unit-testable.
2. Emails-only timeline — rejected: drops the status events, which are what make it a story ("נשלחה → 6 ימים → ביקשו השלמות").
3. A persisted timeline table — rejected: everything is derivable; it adds a migration and a sync problem.

## Design

### 1. Auto-reply detection (no migration)

An inbound email is **automatic** when either:
- it was filed by `matchAck` (`match_method = 'auto_ack'`), or
- at ingest its headers carry an RFC 3834 / common auto-reply marker: `Auto-Submitted: auto-replied` (**not** `auto-generated` — an insurer portal’s system notice such as "נדרשים מסמכים" carries it and must stay pending; amended after final review), `X-Autoreply`, `X-Autorespond`, or `Precedence: auto_reply`. (Header names are already lower-cased by `provider.ts`.)

New pure `isAutoReply(headers)` in `lib/email/classify.ts`. In `ingestInbound`, when the email is automatic, insert it with `handled_at = now`, `handled_as = 'auto'` (both columns exist since migration 015; `handled_as` is unconstrained text). Export `HANDLED_AUTO = "auto"` next to `HANDLED_NONE` in `lib/email/pending.ts`.

Read side: `isAutoEmail(email) = handled_as === 'auto' || match_method === 'auto_ack'`. The second clause covers auto-acks stored before this change, which are currently pending. `load.ts` adds `match_method` to its `SELECT` and to `EmailRow`. `isPendingEmail` returns false for auto emails. `canUnassign` treats `'auto'` like `'none'`, since a timing-based guess can be wrong and must stay movable back to the inbox.

An auto bubble is muted, single-line ("הודעה אוטומטית · התקבלה"), and expandable. It carries a quiet "לעדכן סטטוס בכל זאת" link that reveals the normal `EmailActions` row, which covers the rare case where a "no-reply" sender actually carried a decision. *(Builder: confirm `PATCH /api/emails/[id]/handled` and `/handling` with `email_id` accept an email whose `handled_at` is already set; if they compare-and-set on null, the link may simply open the status dialog without `email_id`.)*

### 2. Timeline model — `lib/email/timeline.ts` (pure)

```ts
type TimelineItem =
  | { kind: "email"; at: string; email: EmailRow; pending: boolean; auto: boolean }
  | { kind: "status"; at: string; to: HandlingStatus; note: string | null }   // from claim_events
  | { kind: "gap"; days: number; waiting: boolean };                         // derived
buildTimeline(emails, events, { now, claim }): { items: TimelineItem[]; pendingCount: number }
```

- Merge emails and status events, ascending by time.
- `submission_confirmed` renders as a status item "נשלחה ל<insurer>". It usually sits right next to the outbound email, and the pair is kept (the email is the content, the status is the state).
- **Gap markers:** between two consecutive items ≥ 3 calendar days apart → `{ gap, days }` ("6 ימים"). After the last item, if the claim is open and sent and the last item is not an inbound non-auto email → trailing `{ gap, days: now − last, waiting: true }` ("ממתינים 6 ימים לתשובה"), shown only when ≥ 3 days. Threshold is a constant. *(my call)*
- **Long histories:** when there are more than 8 items, all but the last 6 collapse behind "הצגת N פריטים קודמים". Newest stays at the bottom, next to the pending actions. *(my call)*

### 3. Rendering — `ClaimTimeline.tsx` replaces `CorrespondencePanel`

- Keeps `id="correspondence"` so the cockpit header's "next action" scroll target still works.
- Header: "התכתבות עם <insurer>" + `(N)` + amber "· 1 ממתין לטיפול" when `pendingCount > 0`.
- Outbound bubble: one side, brand-soft background, "שלחנו ל<insurer>", subject + attachment count collapsed (the packet's body is ours and long). "המייל חזר" badge stays.
- Inbound bubble: other side, white, sender label, time, folded body, attachments, then the status/unassign footer exactly as `CorrespondencePanel` does today (`EmailActions` when pending; "עודכן לפי המייל: …" / "סומן: אין שינוי" when handled).
- Pending bubble: amber border + background + "ממתין לטיפול" badge.
- Status and gap items: centred muted separators.
- `EmailCard.tsx` stays for the inbox, with the sender-label and quote-fold upgrades (shared helpers).
- RTL: bubbles use logical `ms-`/`me-` margins. Bodies keep `dir="auto"`, and addresses keep `<bdi dir="ltr">`.

### 4. Placement on the claim page

In the סקירה tab main column: when `handlingEffective` is non-null (sent), the timeline renders **first**, above the classification and checklist panels. Otherwise it stays where `CorrespondencePanel` is today. It is still hidden when the claim has no mail.

### 5. Sender label — `senderLabel(addr, ctx)` in `lib/email/`

Inbound: the insurer whose `domains` (from `submission/directory.ts`) match the sender domain, including subdomains as `classifyKind` does. Else, if the sender equals a recipient of an outbound email on this claim, that claim's insurer label. Else the raw address. Outbound: "שלחנו ל" + the label of the first recipient by the same rules.

### 6. Quote folding — `splitQuoted(body)` in `lib/email/` (pure)

Returns `{ own, quoted }`. Cuts at the first line matching a reply-header marker: `From:` / `מאת:` at line start, `-----Original Message-----`, an Outlook `____…` separator line (≥ 10 underscores), Gmail's `On … wrote:` / `בתאריך … כתב/ה:`, or a run of `>`-prefixed lines. When nothing matches, or `own` would be empty, it returns the whole body as `own`, which is today's behaviour. `quoted` renders behind "הצגת ההודעה המקורית". Unit tests use real insurer reply bodies from dev/prod, anonymised. *(Builder: pull 3–5 real bodies before finalising the markers.)*

### 7. Claims list (`lib/dashboard/compose.ts`, `app/dashboard/page.tsx`)

- `ComposeClaim` gains `pending_email: boolean`. The page computes it with one query: inbound, `handled_at is null`, `claim_id not null`. Auto rows need no filter because they're inserted handled. Pre-change `auto_ack` rows are excluded with `match_method <> 'auto_ack'` (null-safe). Fail-soft like the existing `last_email_at` query.
- `needs_action` adds `|| pending_email` (still only for non-closed claims). Pending-on-unsent claims can't occur, because `isPendingEmail` requires a sent claim, so the page should apply the same rule: `pending_email` counts only when `handling_effective` is non-null.
- `fresh === "email"` ⇔ `pending_email`. The 24h email freshness rule is dropped, since a handled email isn't news and an auto-ack never was. `activity_at` still folds in `last_email_at` for ordering.

## Constraints

- **No migration.** Everything rides on 013/015 columns. Deploy is code-only.
- Email bodies are third-party text: plain text only, never markup. This is unchanged.
- Hebrew UI strings go in `lib/email/copy.ts`; English identifiers.
- Next 16: read `web/node_modules/next/dist/docs/` before touching page/route code (`web/AGENTS.md`).

## Testing

Unit (Vitest): `isAutoReply`, `isAutoEmail`/`isPendingEmail`/`canUnassign` with `'auto'`, `buildTimeline` (ordering, gap thresholds, trailing waiting gap, collapse), `splitQuoted` (each marker + no-marker + empty-own), `senderLabel`, `composeDashboard` (`pending_email` → red dot + badge; handled → no badge after 24h rule removal), `ingestInbound` (auto headers → inserted handled `'auto'`). Visual check in the browser preview on a seeded claim with outbound + auto-ack + pending + handled emails, RTL.

## Left to the builder

Bubble styling within the existing tokens (`ink/muted/line/canvas/brand`, zinc→slate shell). Exact Hebrew copy beyond the strings named here. Whether `ClaimTimeline` is a server component with client islands (`EmailActions`, `UnassignEmail`, the collapse toggle) — preferred — or a client component.
