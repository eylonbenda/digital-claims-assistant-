# Claim Email Timeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the claim page's flat correspondence list with a chronological, chat-style timeline. Auto-replies are not counted as waiting, and a waiting insurer email is impossible to miss on both the claim and the claims list.

**Architecture:** Pure helpers in `web/src/lib/email/` (auto-reply detection, quote folding, sender label, timeline builder) feed a new `ClaimTimeline` server component that replaces `CorrespondencePanel`. The ingest pipeline marks auto-replies handled at insert. `composeDashboard` gains a `pending_email` input that drives the red dot and the "מייל חדש" badge.

**Tech Stack:** Next.js 16 (App Router, server components), TypeScript, Supabase JS, Vitest, Tailwind.

**Spec:** `docs/superpowers/specs/2026-11-28-email-timeline-design.md`

## Global Constraints

- **No migration.** Use only columns from migrations 013 and 015 (`handled_at`, `handled_as` text, `match_method`).
- `HANDLED_AUTO = "auto"` is the `handled_as` value for automatic replies.
- An inbound email is automatic iff `handled_as === "auto"` OR `match_method === "auto_ack"`.
- Auto-reply headers (lower-cased names): `auto-submitted: auto-replied` only (amended after final review: not `auto-generated`), `x-autoreply`, `x-autorespond`, `precedence: auto_reply`.
- **No body/subject keyword detection** of acknowledgements.
- Gap threshold: `GAP_DAYS = 3` calendar days. Collapse when there are more than `COLLAPSE_OVER = 8` items, keeping the last `KEEP_LAST = 6`.
- Email bodies are plain text, rendered as text only (`whitespace-pre-wrap`, `dir="auto"`), never as markup.
- Hebrew UI strings live in `web/src/lib/email/copy.ts` (`EMAIL_COPY`). English identifiers.
- Next 16: before editing page code, read the relevant parts of `web/node_modules/next/dist/docs/` (per `web/AGENTS.md`).
- A fresh worktree has no `web/node_modules`. Junction or install it per [[claims-worktree-dev-server]] before running tests.

## Review Focus

- **Header `Auto-Submitted: no`** (an explicitly human message) must NOT be treated as automatic. Pinned in Task 1.
- **Body that is only a quote** (a bare forward, or a reply typed below the quote): `own` would be empty. Show the whole body, never an empty bubble. Pinned in Task 2.
- **Sent claim with emails but no status events** (legacy claims hand-ticked as sent before `handling_changed` existed): the timeline must still render and still compute the trailing waiting gap from the last email. Pinned in Task 3.
- **Pre-015 database**: `loadClaimEmails` already falls back to "everything handled". The timeline must then show zero pending and no actions. Pinned in Task 3 (`pendingCount` is derived only from `isPendingEmail`).
- **Waiting email on a closed claim**: no red dot and no badge on the list. Pinned in Task 5.

---

### Task 1: Auto-reply detection and the "auto" handled state

**Files:**
- Modify: `web/src/lib/email/classify.ts` (add `isAutoReply`)
- Modify: `web/src/lib/email/pending.ts` (`HANDLED_AUTO`, `isAutoEmail`, `isPendingEmail`, `canUnassign`)
- Modify: `web/src/lib/email/ingest.ts` (ingest `EmailRow` gains optional `handled_at`/`handled_as`; set them for auto mail)
- Modify: `web/src/lib/email/load.ts` (`SELECT` + `EmailRow` gain `match_method`)
- Test: `web/src/lib/email/email.test.ts`, `web/src/lib/email/pending.test.ts`, `web/src/lib/email/ingest.test.ts`

**Interfaces:**
- Produces: `isAutoReply(headers: Record<string, string>): boolean` (classify.ts)
- Produces: `HANDLED_AUTO = "auto"`, `isAutoEmail(e: { direction: "outbound" | "inbound"; handled_as: string | null; match_method?: MatchMethod | null }): boolean` (pending.ts)
- Produces: `isPendingEmail(email: { direction; handled_at; handled_as?: string | null; match_method?: MatchMethod | null }, claim)`, with the signature widened and existing callers unchanged
- Produces: `load.ts` `EmailRow.match_method: MatchMethod | null`

- [ ] **Step 1: Write failing tests**
  - `email.test.ts` → `describe("isAutoReply")`:
    - `{ "auto-submitted": "auto-replied" }` → true
    - `{ "auto-submitted": "auto-generated" }` → true
    - `{ "auto-submitted": " No " }` → false
    - `{ "x-autoreply": "yes" }` → true
    - `{ "x-autorespond": "1" }` → true
    - `{ precedence: "auto_reply" }` → true
    - `{ precedence: "bulk" }` → false
    - `{}` → false
  - `pending.test.ts`:
    - `isAutoEmail` is true for `handled_as: "auto"`, true for `match_method: "auto_ack"` with `handled_as: null`, false for an outbound email even with `match_method: "auto_ack"`.
    - `isPendingEmail` is false for an unhandled inbound email with `match_method: "auto_ack"` on a sent open claim.
    - `canUnassign({ direction: "inbound", handled_as: "auto" })` → true.
  - `ingest.test.ts`:
    - "auto-reply headers → stored handled as auto": given a fake inbound email with `headers: { "auto-submitted": "auto-replied" }` and a fixed `now`, the stored row has `handled_as: "auto"` and `handled_at === now.toISOString()`.
    - A normal email's row has no `handled_at` key (or `undefined`).

- [ ] **Step 2: Run** `npx vitest run src/lib/email`. Expected: the new cases FAIL (`isAutoReply`/`isAutoEmail` not exported).

- [ ] **Step 3: Implement**
  - `isAutoReply` per Global Constraints.
  - `isAutoEmail`; `isPendingEmail` adds `&& !isAutoEmail(email)`, where `handled_as` defaults to null when absent; `canUnassign` accepts `HANDLED_NONE` or `HANDLED_AUTO`.
  - In `ingestInbound`, auto = `isAutoReply(email.headers) || match?.method === "auto_ack"`; when true, add `handled_at: now.toISOString(), handled_as: HANDLED_AUTO` to the inserted row. Use the existing `opts.now`.
  - `load.ts`: add `match_method` to `SELECT` and to `EmailRow`.

- [ ] **Step 4: Run** `npx vitest run src/lib/email`. Expected: all PASS.

- [ ] **Step 5: Commit** `feat(email): mark automatic replies handled at ingest`

---

### Task 2: Quote folding and sender label

**Files:**
- Create: `web/src/lib/email/display.ts`
- Test: `web/src/lib/email/display.test.ts`

**Interfaces:**
- Produces: `splitQuoted(body: string | null): { own: string; quoted: string | null }`
- Produces: `senderLabel(addr: string, ctx: { claimInsurerLabel: string | null; outboundRecipients: string[] }): string`, which returns the insurer label from `INSURER_DIRECTORY[*].domains` (subdomains count), else `ctx.claimInsurerLabel` when `addressOf(addr)` is in `outboundRecipients` (lower-cased), else `addr`.
- Produces: `insurerLabelForDomain(addr: string): string | null`, used by `senderLabel` and for outbound "שלחנו ל…".

- [ ] **Step 1: Pull 3–5 real inbound insurer bodies** from dev (`claim_emails.text_body`, `direction = 'inbound'`, via the Supabase dev MCP `execute_sql`), anonymise names, plates and IDs, and use them as fixtures. If dev has none, ask the user for prod samples before finalising the markers.

- [ ] **Step 2: Write failing tests** `display.test.ts`:
  - `splitQuoted`:
    - Cuts at each marker: a line starting `From:`, a line starting `מאת:`, `-----Original Message-----`, a line of ≥ 10 `_`, `On Mon, 3 Nov 2026 at 10:00, X <x@y.co> wrote:`, `בתאריך יום ב׳, 3 בנוב׳ 2026, X כתב/ה:`, and a run of `>` lines. Each assertion checks `own` (trimmed) and that `quoted` starts with the marker line.
    - No marker → `{ own: body, quoted: null }`.
    - A marker on the first line (nothing above it) → `{ own: body, quoted: null }`.
    - `null` → `{ own: "", quoted: null }`.
    - Each real fixture from Step 1 → `own` equals the insurer's own text.
  - `senderLabel`:
    - `"tviot-r@clal-ins.co.il"` → `"כלל"`
    - `"x@claims.migdal.co.il"` → `"מגדל"`
    - An unknown domain that is in `outboundRecipients` → `claimInsurerLabel`
    - An unknown domain with no match → the address unchanged

- [ ] **Step 3: Implement** both in `display.ts`. Reuse `addressOf` from `classify.ts`. Match markers with line-anchored regexes over `body.split(/\r?\n/)`.

- [ ] **Step 4: Run** `npx vitest run src/lib/email/display.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(email): fold quoted history and label senders by insurer`

---

### Task 3: Timeline builder

**Files:**
- Create: `web/src/lib/email/timeline.ts`
- Test: `web/src/lib/email/timeline.test.ts`

**Interfaces:**
- Consumes: `EmailRow` (load.ts), `isPendingEmail`, `isAutoEmail` (Task 1), `HandlingStatus`
- Produces:
```ts
export type TimelineEvent = { type: "submission_confirmed" | "handling_changed"; created_at: string; payload_json: { to?: string; note?: string } | null };
export type TimelineItem =
  | { kind: "email"; at: string; email: EmailRow; pending: boolean; auto: boolean }
  | { kind: "status"; at: string; to: HandlingStatus; note: string | null }
  | { kind: "gap"; days: number; waiting: boolean };
export const GAP_DAYS = 3, COLLAPSE_OVER = 8, KEEP_LAST = 6;
export function buildTimeline(
  emails: EmailRow[], events: TimelineEvent[],
  opts: { now: Date; claim: { handlingEffective: HandlingStatus | null; closed: boolean } },
): { items: TimelineItem[]; hiddenCount: number; pendingCount: number };
```
- `submission_confirmed` → `{ kind: "status", to: "sent" }`. `handling_changed` → `to = payload.to` (skip the event if it is not `isHandlingStatus`), `note = payload.note ?? null`.
- `items` is ascending by `at`. Gap items carry no `at`; they sit between neighbours. `hiddenCount` = how many leading non-gap items were collapsed. The component renders "הצגת N פריטים קודמים" and the caller can request all items through `opts.expandAll?: boolean`.

- [ ] **Step 1: Write failing tests** `timeline.test.ts`:
  - Merges emails, which load.ts returns newest-first, with events into ascending order.
  - Two items 6 days apart → a `{ kind: "gap", days: 6, waiting: false }` between them. Items 2 days apart → no gap.
  - Sent open claim whose last item is an outbound email 5 days before `now` → a trailing `{ gap, days: 5, waiting: true }`. Same, but the last item is an inbound non-auto email → no trailing gap. Last item is an inbound auto email → trailing gap present.
  - Closed claim, or `handlingEffective: null` → no trailing gap.
  - **Legacy:** emails only, zero events, sent claim → items are emails only and the trailing gap is still computed.
  - `pendingCount` counts only `isPendingEmail` emails. All emails having `handled_at` set (the pre-015 fallback) → `pendingCount: 0`.
  - 10 non-gap items → `hiddenCount: 4`, and `items` starts at the 5th. With `expandAll: true` → `hiddenCount: 0`.
  - A `handling_changed` event with `to: "bogus"` → skipped.

- [ ] **Step 2: Run** `npx vitest run src/lib/email/timeline.test.ts`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `buildTimeline`. Day difference = `Math.floor((b - a) / 86_400_000)`. Collapse is applied before gaps are inserted, so a gap never leads the visible list.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(email): pure claim timeline builder`

---

### Task 4: `ClaimTimeline` on the claim page, inbox card upgrades

**Files:**
- Create: `web/src/app/dashboard/[id]/ClaimTimeline.tsx` (server component)
- Create: `web/src/app/dashboard/[id]/TimelineExpand.tsx` (client island: the "show earlier" toggle, and the auto-email "לעדכן סטטוס בכל זאת" reveal)
- Delete: `web/src/app/dashboard/[id]/CorrespondencePanel.tsx`
- Modify: `web/src/app/dashboard/[id]/page.tsx` (load the timeline events; move placement)
- Modify: `web/src/app/dashboard/inbox/EmailCard.tsx` (sender label + `splitQuoted`)
- Modify: `web/src/lib/email/copy.ts` (new strings)

**Interfaces:**
- Consumes: `buildTimeline`, `TimelineEvent` (Task 3); `splitQuoted`, `senderLabel`, `insurerLabelForDomain` (Task 2); `isAutoEmail`, `HANDLED_AUTO` (Task 1); existing `EmailActions`, `UnassignEmail`
- `ClaimTimeline` props: today's `CorrespondencePanel` props + `events: TimelineEvent[]` + `insurerLabel: string | null`

- [ ] **Step 1: Add copy** to `EMAIL_COPY`:
  - `timelineTitle: "התכתבות"`, `timelineWith: (l: string) => \`התכתבות עם ${l}\``
  - `pendingCount: (n: number) => n === 1 ? "1 ממתין לטיפול" : \`${n} ממתינים לטיפול\``, `pendingBadge: "ממתין לטיפול"`
  - `sentTo: (l: string) => \`שלחנו ל${l}\``, `autoReply: "הודעה אוטומטית"`, `autoUpdateAnyway: "לעדכן סטטוס בכל זאת"`
  - `showQuoted: "הצגת ההודעה המקורית"`, `showEarlier: (n: number) => \`הצגת ${n} פריטים קודמים\``
  - `gapDays: (d: number) => \`${d} ימים\``, `waitingDays: (d: number) => \`ממתינים ${d} ימים לתשובה\``
  - `attachmentsCount: (n: number) => \`${n} קבצים מצורפים\``
  - The status separator text uses `HANDLING_LABEL[to]`; `"sent"` renders as `sentTo(insurerLabel)` or "נשלחה למבטחת".

- [ ] **Step 2: Load events in `page.tsx`.** Only when `claimEmails.length > 0`: `claim_events` with `.eq("claim_id", id).in("type", ["submission_confirmed", "handling_changed"])`, selecting `type, created_at, payload_json`. Best-effort: on error, `[]`. Insurer label = `claim_type === "own_policy" ? policy_insurer : at_fault_insurer`, mapped through `INSURER_LABEL`, the same key choice as `app/dashboard/page.tsx`.

- [ ] **Step 3: Placement.** Render `<ClaimTimeline …/>` as the first child of the main column when `handlingEffective` is non-null. Otherwise render it where `CorrespondencePanel` is today. Never when `claimEmails.length === 0`. Keep `id="correspondence"` and `scroll-mt-4` on its `<section>`.

- [ ] **Step 4: Build `ClaimTimeline`.** Header: `timelineWith(insurerLabel)` or `timelineTitle`, then `(total emails)`, then amber `pendingCount(n)` when > 0.
  - Outbound: bubble aligned to the start (`me-10`), `bg-brand-soft`, title `sentTo(insurerLabelForDomain(to[0]) ?? insurerLabel ?? to[0])`, the subject in muted text, `attachmentsCount`, body collapsed in `<details>`, and the existing delivery-failed badge.
  - Inbound: aligned to the end (`ms-10`), white, `senderLabel(...)` + time, `splitQuoted(...).own`, `quoted` behind `<details>`/`showQuoted`, attachments as in `EmailCard`, then the footer exactly as `CorrespondencePanel` decides it (`EmailActions` when `pending`; "עודכן לפי המייל" / "סומן: אין שינוי" when handled; `UnassignEmail` when `canUnassign`).
  - Pending inbound: `border-2 border-amber-400 bg-amber-50` + `pendingBadge`.
  - Auto inbound: one muted line `${autoReply} · ${time}`, expandable to its body. On a sent open claim, a `TimelineExpand` link `autoUpdateAnyway` reveals `EmailActions`. Note that "אין שינוי" there is a harmless no-op, because the route compare-and-sets on `handled_at is null`.
  - Status and gap items: centred `text-xs text-muted` separators. A waiting gap uses `waitingDays`.
  - Collapse: when `hiddenCount > 0`, `TimelineExpand` re-requests the full timeline. Simplest form: render all items server-side and have the client island hide the first `hiddenCount` items until clicked.

- [ ] **Step 5: Upgrade `EmailCard`** (inbox): title line = `senderLabel(from_addr, { claimInsurerLabel: null, outboundRecipients: [] })` for inbound, with the subject moved to a muted second line; body = `splitQuoted(...).own`, with `quoted` behind `showQuoted`.

- [ ] **Step 6: Delete `CorrespondencePanel.tsx`.** Then confirm no imports are left: `grep -r CorrespondencePanel web/src` returns nothing.

- [ ] **Step 7: Run** `npx tsc --noEmit` and `npx vitest run`. Expected: tsc exits 0, and all tests pass.

- [ ] **Step 8: Commit** `feat(claim): chat-style email timeline replaces the correspondence list`

---

### Task 5: Claims list: a waiting email needs her

**Files:**
- Modify: `web/src/lib/dashboard/compose.ts`
- Modify: `web/src/app/dashboard/page.tsx`
- Test: `web/src/lib/dashboard/compose.test.ts`

**Interfaces:**
- `ComposeClaim` gains `pending_email?: boolean`.

- [ ] **Step 1: Write failing tests** in `compose.test.ts`:
  - Sent open claim, `pending_email: true`, `last_email_at` 3 days ago → `needs_action: true`, `fresh: "email"`.
  - Same claim with `pending_email: false`, `last_email_at` 1 hour ago → `fresh: null` (the 24h email freshness rule is gone) and `needs_action` unchanged from before (false for `handling_effective: "sent"`).
  - Closed claim with `pending_email: true` → `needs_action: false`, `fresh: null`.
  - `submitted`/`upload` freshness still wins over `email`, the precedence that exists today.
  - Existing cases in `compose.test.ts` / `compose-handling.test.ts` that expect `fresh: "email"` from a recent `last_email_at` alone: rewrite them to pass `pending_email: true`. The rule changed; it isn't a regression.

- [ ] **Step 2: Run** `npx vitest run src/lib/dashboard/compose.test.ts`. Expected: the new cases FAIL.

- [ ] **Step 3: Implement.** `const pendingEmail = !closed && !!c.pending_email && !!c.handling_effective;`. In the `fresh` chain, replace `isRecent(c.last_email_at) ? "email"` with `pendingEmail ? "email"`. In `needs_action`, add `|| pendingEmail`. `activity_at` stays unchanged.

- [ ] **Step 4: Wire `page.tsx`.** One extra query, best-effort like `emailRows`: `claim_emails` selecting `claim_id, match_method`, filtered on `.eq("direction", "inbound").is("handled_at", null).not("claim_id", "is", null)`. Build `pendingEmailBy: Set<string>` from rows where `match_method !== "auto_ack"`. Pass `pending_email: pendingEmailBy.has(c.id)`. On error (pre-015), use an empty set.

- [ ] **Step 5: Run** `npx vitest run` and `npx tsc --noEmit`. Expected: PASS and exit 0.

- [ ] **Step 6: Commit** `feat(dashboard): a waiting insurer email turns on "צריך אותך" until handled`

---

### Task 6: Verify, sync docs, open the PR

- [ ] **Step 1: Run** `npm run build` in `web/`. Expected: `✓ Compiled` and no type errors. Paste the output in the handoff, per [[done-bar-build-first]].
- [ ] **Step 2: Browser check.** Start the worktree's preview server (per [[claims-worktree-dev-server]]). On a dev claim that has been sent, seed via dev SQL one outbound email, one `auto_ack` inbound, one pending inbound with a quoted body and an attachment, and one handled inbound. Check:
  - The timeline leads the סקירה tab.
  - Order is oldest → newest.
  - Gap separators appear.
  - Only one bubble is amber, and the header shows "1 ממתין לטיפול".
  - The auto bubble is muted.
  - The quote is folded.
  - The sender reads as the insurer's name.
  - RTL is correct.
  - The cockpit "next action" scrolls to the timeline.
  - The list row has the red dot and "מייל חדש".
  - Clicking "אין שינוי בסטטוס" clears both.
  - Take screenshots.
- [ ] **Step 3: Run the `doc-sync` skill in-session.** It should update `docs/app-map.md` (`/dashboard/[id]` row, `email/` module: `display.ts`, `timeline.ts`), `docs/claim-management.md` (§ ניהול התביעה מול המבטחת), and the `docs/status.md` breadcrumb with "**No migration.**".
- [ ] **Step 4:** Confirm `origin/main` hasn't moved under the branch, merging if needed. Then `git push -u origin feat/email-timeline` and `gh pr create --base main`. The body ends with the Claude Code attribution line.
