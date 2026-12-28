# Clerk Assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A panel above the claims list that tells the clerk what needs her, why, and lets her send the reminder, with claims coming back by themselves on an answer or on silence.

**Architecture:** One pure function (`workItem`) turns the facts of a claim into `act | waiting | none`. A batched server loader gathers the facts and feeds the panel, the red dot and the row line. Reminders reuse the existing send paths; "handled by phone" is a new `claim_events` type that restarts the matching wait.

**Tech Stack:** Next.js 16, TypeScript, Supabase, Vitest (node environment, no component tests), Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-25-clerk-assistant-design.md` (approved 2026-12-28). Read it with this plan.

## Global Constraints

- All paths below are under `web/src/` unless they start with `docs/` or `web/`. Run commands from `web/`.
- Read `web/node_modules/next/dist/docs/` before writing Next code (v16). A fresh worktree needs `npm ci`.
- **Three PRs, each cut from `origin/main` after the previous one is merged** (`--base main`, never stacked): **A** = Tasks 1–5 `feat/assistant-worklist`, **B** = Tasks 6–8 `feat/assistant-panel`, **C** = Tasks 9–11 `feat/assistant-drawer`. Before each `gh pr create`: `npx vitest run`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, then the `doc-sync` skill. Never self-merge.
- No migration. No model call. No new data to Anthropic. Nothing is sent without her click.
- Panel off (the default) = the dashboard renders exactly as today.
- Waits: insurer 7 days (`NUDGE_AFTER_DAYS`), appraiser 4, client = each rule's `cooldownDays`, no movement 14.
- English identifiers, Hebrew UI strings, RTL. Copy quoted here is exact.
- Public repo: invented names only in fixtures, no phone numbers of real people.
- Commit messages end with a `Co-Authored-By: Claude <model> <noreply@anthropic.com>` trailer.

## Decisions this plan adds to the spec

1. **A claim whose handling status is `paid` is `none`**, like a closed one; `claimStage` already shows it as closed.
2. **A `SEND_RULES` task with nothing to ask the client for** (`collect_private_report_docs` with no missing client documents, which `buildQueue` puts in `doToday` with `escalation: false`) is the clerk's own work, so it makes a `task` row. The spec's table would have hidden it.
3. **The row line in the table follows the panel** when the panel is on, otherwise the table would say "תורך: מעקב תשובת מבטח · באיחור" about a claim the panel calls waiting.
4. **Reads are paged.** PostgREST can cut a result at 1,000 rows with no error, and a cut read is a hidden row.
5. In PR B every button reads "לפתוח את התיק" for the reminder kinds, because the drawer does not exist yet. **Do not enable a garage before PR C.**

## Review Focus

1. A read cut at 1,000 rows, or one failed read out of many → "load failed", never "הכול מטופל" (Tasks 4, 6).
2. WhatsApp opened but logging it failed → the retry must log only, not open a second message (Task 10).
3. The page refreshes (`RefreshOnFocus`) while she is editing in the drawer → her text and the drawer survive (Task 10).
4. Another clerk already sent the insurer reminder → the drawer says it is no longer needed instead of sending twice (Tasks 9, 10).
5. A client with no phone, or a claim with no insurer address → no dead button; the row opens the claim and still offers "כבר טיפלתי בזה" (Tasks 6, 10).

## File Structure

| File | Responsibility |
|---|---|
| `lib/assistant/actions.ts` (new) | `assistant_action` event: kinds, parties, parsing touches |
| `lib/assistant/worklist.ts` (new) | pure rules: `workItem`, `sortRows` |
| `lib/assistant/copy.ts` (new) | every Hebrew string of the feature |
| `lib/assistant/load.ts` (new) | batched reads → `WorklistRow[]` or null |
| `lib/supabase/read-all.ts` (new) | paged read that **throws** on error; replaces the private one in `overview/report/page.tsx`, which returns partial rows |
| `lib/submission/ready.ts` (new) | "ready to send" test shared with the claim page |
| `lib/handling/nudge-draft.ts` (new) | the insurer reminder, assembled once for page and drawer |
| `lib/handling/{nudge,followup}.ts`, `lib/outbound/{queue,load}.ts` | waits count touches; wait before escalation |
| `app/api/claims/[id]/assistant/route.ts` (new) | GET insurer draft, POST action |
| `app/dashboard/AssistantPanel.tsx`, `AssistantDrawer.tsx` (new) | UI |
| `lib/dashboard/{flags,compose,list}.ts`, `app/dashboard/{page,ClaimsList,Pager}.tsx`, `app/dashboard/[id]/page.tsx` | wiring |

---

# PR A — the rules (no visible panel)

### Task 1: The action event and touches

**Files:** Create `lib/assistant/actions.ts`; Test `lib/assistant/actions.test.ts`

**Interfaces — Produces:**

```ts
export const EV_ASSISTANT_ACTION = "assistant_action";
export type WorkKind = "insurer_email" | "docs_requested" | "rejected" | "ready_to_send" | "classify"
  | "insurer_silent" | "client_call" | "client_silent" | "appraiser_silent" | "task" | "no_update";
export const KIND_ORDER: readonly WorkKind[];            // exactly the order above
export type Party = "client" | "insurer" | "appraiser" | "us";
export type ActionKind = "insurer_silent" | "client_call" | "client_silent" | "appraiser_silent" | "no_update";
export const PARTY_OF: Record<ActionKind, Party>;        // no_update → "us"
export type ActionHow = "sent" | "handled";
export function parseAction(body: unknown): { kind: ActionKind; how: ActionHow } | null;
export type ActionEvent = { claim_id: string; created_at: string; payload_json: unknown };
/** ISO times that restart the party's wait. "handled" always; "sent" only for the appraiser. */
export function touchesFor(events: ActionEvent[], claimId: string, party: Party): string[];
```

- [ ] **Step 1: Failing tests**

```ts
const ev = (kind: string, party: string, how: string, claim_id = "c1") =>
  ({ claim_id, created_at: "2026-12-20T10:00:00Z", payload_json: { kind, party, how } });
it("handled is a touch for its party only", () => {
  const e = [ev("insurer_silent", "insurer", "handled")];
  expect(touchesFor(e, "c1", "insurer")).toEqual(["2026-12-20T10:00:00Z"]);
  expect(touchesFor(e, "c1", "client")).toEqual([]);
  expect(touchesFor(e, "c2", "insurer")).toEqual([]);
});
it("sent is a touch only for the appraiser", () => {
  expect(touchesFor([ev("client_silent", "client", "sent")], "c1", "client")).toEqual([]);
  expect(touchesFor([ev("appraiser_silent", "appraiser", "sent")], "c1", "appraiser")).toHaveLength(1);
});
it("ignores a malformed payload", () => {
  expect(touchesFor([{ claim_id: "c1", created_at: "2026-12-20T10:00:00Z", payload_json: null }], "c1", "client")).toEqual([]);
});
it("parseAction refuses unknown kinds and hows, and kinds that are not hers to clear", () => {
  expect(parseAction({ kind: "client_call", how: "handled" })).toEqual({ kind: "client_call", how: "handled" });
  for (const b of [null, {}, { kind: "task", how: "handled" }, { kind: "client_call", how: "skipped" }]) expect(parseAction(b)).toBeNull();
});
```

- [ ] **Step 2:** `npx vitest run src/lib/assistant/actions.test.ts` → FAIL (module not found)
- [ ] **Step 3:** Implement `actions.ts` to the signatures above.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(assistant): action event and touches`

### Task 2: Client queue — wait before escalation, touches, and visible waits

**Files:** Modify `lib/outbound/queue.ts`, `lib/outbound/load.ts`; create `lib/supabase/read-all.ts`; modify `app/dashboard/overview/report/page.tsx` (use it, with its own catch that logs and returns `[]`); Test `lib/outbound/queue.test.ts`, `lib/supabase/read-all.test.ts`; fix fixtures in `lib/dashboard/compose.test.ts`

**Interfaces:**
- Consumes: `EV_ASSISTANT_ACTION`, `touchesFor` (Task 1)
- Produces:

```ts
// queue.ts
export type DoItem = { /* existing fields */ task_id: string; task_key: string | null };
export type QueueWait = { claim_id: string; since: string; returns_at: string };
export type OutboundQueue = { send: SendItem[]; doToday: DoItem[]; waiting: QueueWait[] };
// buildQueue input gains: touches?: { claim_id: string; at: string }[]   (client touches; default [])

// read-all.ts — pages of 1000 until a short page; throws the error of any page
export async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]>;
```

- [ ] **Step 1: Failing tests** (`queue.test.ts`; extend the file's `build` helper with an optional fourth argument `touches`)

```ts
describe("buildQueue — the wait comes before the phone call", () => {
  const three = [ev({ created_at: daysAgo(9) }), ev({ created_at: daysAgo(6) }), ev({ created_at: daysAgo(1) })];
  it("asks for no call right after the third reminder", () => {
    const q = build([claim()], [task()], three);
    expect(q.doToday).toEqual([]);
    expect(q.waiting).toEqual([{ claim_id: "c1", since: daysAgo(1), returns_at: daysAgo(-2) }]);
  });
  it("asks for the call once the wait has passed", () => {
    const old = three.map((e, i) => ({ ...e, created_at: daysAgo(12 - 3 * i) })); // last one 6 days ago
    expect(build([claim()], [task()], old).doToday).toEqual([
      expect.objectContaining({ escalation: true, task_key: "chase_missing_docs", task_id: "t1" }),
    ]);
  });
  it("a phone call restarts every client rule on the claim, and is not counted as a reminder", () => {
    const old = three.map((e, i) => ({ ...e, created_at: daysAgo(12 - 3 * i) }));
    const tasks = [task(), task({ id: "t2", key: "get_tp_insurer" })];
    const q = build([claim()], tasks, old, [{ claim_id: "c1", at: daysAgo(1) }]);
    expect(q.send).toEqual([]);
    expect(q.doToday).toEqual([]);
    const later = build([claim()], [task()], old, [{ claim_id: "c1", at: daysAgo(4) }]);
    expect(later.doToday[0].title).toContain("3 תזכורות");
  });
  it("a claim that used today's slot on another rule is waiting, not lost", () => {
    const q = build([claim()], [task({ key: "get_tp_insurer" })], [ev({ created_at: NOW.toISOString() })]);
    expect(q.send).toEqual([]);
    expect(q.waiting).toEqual([{ claim_id: "c1", since: NOW.toISOString(), returns_at: "2026-08-11T00:00:00.000Z" }]);
  });
});
```

`read-all.test.ts`: a fake source of 2,500 rows returns all 2,500 in three calls with ranges `[0,999] [1000,1999] [2000,2999]`; exactly 1,000 rows makes a second call and returns 1,000; an error on the second page rejects.

- [ ] **Step 2:** `npx vitest run src/lib/outbound src/lib/supabase` → new tests FAIL
- [ ] **Step 3:** In `buildQueue`, compute `lastTouch = latest(pair[0]?.created_at, client touches of the claim)` (compare by `Date.parse`); if inside `cooldownDays`, push to `waiting` and `continue`; only then check the give-up count. Push a `waiting` entry when `usedToday` drops a candidate. Both existing `doToday.push` sites and the no-rule site carry `task_id` and `task_key`.
- [ ] **Step 4:** In `loadQueue`: read `claim_events` of type `EV_ASSISTANT_ACTION` for the claims, same 60-day window; a failed read returns null, like `outbound_events`. Pass client touches in. Put the tasks, documents, forms, events and action reads through `readAll`, each with a stable `.order("id")`. The empty result becomes `{ send: [], doToday: [], waiting: [] }`.
- [ ] **Step 5:** Fix the `q()` fixture in `compose.test.ts`. Existing escalation tests whose last send is inside the wait get older dates; do not weaken their assertions.
- [ ] **Step 6:** `npx vitest run src/lib && npx tsc --noEmit` → PASS
- [ ] **Step 7:** Commit `fix(outbound): wait before asking for a phone call; count handled touches`

### Task 3: Insurer wait — touches, status changes, and one reminder builder

**Files:** Modify `lib/handling/nudge.ts`, `lib/handling/followup.ts`, `app/dashboard/[id]/page.tsx`; create `lib/handling/nudge-draft.ts`; Test `lib/handling/{nudge,nudge-draft,followup}.test.ts`

**Interfaces:**
- Consumes: `touchesFor`, `EV_ASSISTANT_ACTION`
- Produces:

```ts
// followup.ts
/** AWAITING_INSURER, except a settlement claim in status "sent" whose route_approved is ticked. */
export function insurerOwesAnswer(status: HandlingStatus | null, claimType: ClaimType, checklistState: Record<string, boolean> | null): boolean;
export function handlingOverdue(i: { tasks: { key: string | null; status: string; due_at: string | null }[]; changedAt: string | null; contactAts: string[]; now: Date }): boolean;

// nudge.ts — both take the nudgeState input plus two optional fields:
//   touchedAts?: string[]; statusChangedAt?: string | null
export function insurerLastContact(input: NudgeInput): string | null;  // no status/closed check
export function nudgeState(input: NudgeInput): NudgeState | null;

// nudge-draft.ts (pure)
export type NudgeDraft = {
  headline: string; body: string;
  replyTo: { emailId: string; to: string; subject: string } | null;
  recipient: string | null;   // for a new email; null when replyTo is set
};
export type NudgeEvent = { claim_id: string; type: string; created_at: string; payload_json: unknown };
export function buildNudgeDraft(i: {
  claimId: string; claimType: ClaimType; status: HandlingStatus | null; closed: boolean;
  checklistState: Record<string, boolean>; statusChangedAt: string | null;
  emails: EmailRow[]; events: NudgeEvent[];   // submission_confirmed, insurer_nudged, assistant_action
  insurerClaimNumber: string | null; businessName: string | null; now: Date;
}): NudgeDraft | null;                         // null = not due, or no address to send to
```

- [ ] **Step 1: Failing tests**

```ts
// nudge.test.ts (existing `base`: sent 10 days ago)
test("a phone call restarts the wait", () => {
  expect(nudgeState({ ...base, touchedAts: [daysAgo(2)] })).toBeNull();
  expect(nudgeState({ ...base, touchedAts: [daysAgo(8)] })?.daysSilent).toBe(8);
});
test("a status change is contact, and the fallback when no send was recorded", () => {
  expect(nudgeState({ ...base, sentAt: daysAgo(40), statusChangedAt: daysAgo(3) })).toBeNull();
  const s = nudgeState({ ...base, sentAt: null, statusChangedAt: daysAgo(20) });
  expect(s).toMatchObject({ daysSilent: 20, sentAt: null, daysSinceSent: null }); // the text must not claim a send date
});
// followup.test.ts
test("a settlement insurer owes nothing once the route is approved", () => {
  expect(insurerOwesAnswer("sent", "third_party_settlement", { route_approved: true })).toBe(false);
  expect(insurerOwesAnswer("sent", "third_party_settlement", {})).toBe(true);
  expect(insurerOwesAnswer("sent", "own_policy", { route_approved: true })).toBe(true);
  expect(insurerOwesAnswer("rejected", "own_policy", {})).toBe(false);
});
test("14 days in a status is not overdue after a recent reminder or call", () => {
  const i = { tasks: [], changedAt: daysAgo(20), contactAts: [] as string[], now: NOW };
  expect(handlingOverdue(i)).toBe(true);
  expect(handlingOverdue({ ...i, contactAts: [daysAgo(3)] })).toBe(false);
  expect(handlingOverdue({ ...i, contactAts: [daysAgo(3)], tasks: [{ key: "follow_up_insurer", status: "todo", due_at: daysAgo(1) }] })).toBe(true);
});
```

`nudge-draft.test.ts`: replies into the insurer's newest non-auto email (`replyTo.emailId` set, `recipient` null); with no insurer mail, `recipient` is the last non-failed outbound `to`, else the newest `submission_confirmed` recipient; null when no address exists; null for a settlement claim in `sent` with `route_approved`; null when an insurer `handled` action is 2 days old.

- [ ] **Step 2:** `npx vitest run src/lib/handling` → FAIL
- [ ] **Step 3:** Implement. `lastContact` becomes the latest of the existing signals, `touchedAts` and `statusChangedAt`; `sentAt` and `nudgesSoFar` are computed as today.
- [ ] **Step 4:** Claim page: replace the inline `nudge` assembly with `buildNudgeDraft` (still only when `emailFeature`); replace the `handlingOverdue` expression with the function, `contactAts` = `insurer_nudged` times + insurer touches; add `EV_ASSISTANT_ACTION` to the event types read, exclude it from `timelineEvents`, and read events whenever `handlingEffective` is set (not only with email on). `pendingSend` becomes null when `imported`.
- [ ] **Step 5:** `npx vitest run && npx tsc --noEmit` → PASS
- [ ] **Step 6:** Commit `refactor(handling): one insurer reminder builder; touches and status changes restart the wait`

### Task 4: `worklist.ts`, the rules

**Files:** Create `lib/assistant/worklist.ts`, `lib/assistant/copy.ts`, `lib/submission/ready.ts`; modify `app/dashboard/[id]/page.tsx` (use `isReadyToSend`); Test `lib/assistant/worklist.test.ts`, `lib/submission/ready.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3
- Produces:

```ts
// ready.ts — not sent, track known, every blocking non-milestone item done
export function isReadyToSend(i: { claimType: ClaimType; handlingEffective: HandlingStatus | null; checklist: ComputedItem[] }): boolean;

// worklist.ts
export const APPRAISER_WAIT_DAYS = 4;
export const NO_UPDATE_DAYS = 14;
export type ClaimFacts = {
  status: string; intakePending: boolean; imported: boolean;
  claimType: ClaimType; checklistState: Record<string, boolean>;
  handling: HandlingStatus | null; handlingChangedAt: string | null;
  createdAt: string; submittedAt: string | null; activityAt: string;
  readyToSend: boolean; docsRequestNote: string | null;
  pendingEmailAt: string | null;               // oldest email waiting for her (isPendingEmail)
  insurerNudge: NudgeState | null; insurerLastContact: string | null;
  send: SendItem | null; doToday: DoItem[]; queueWaits: QueueWait[];
  appraiser: { linkAt: string } | null;        // active clerk link AND no active appraiser_report
  appraiserTouches: string[]; touches: string[];  // touches: every party, for no_update
  tasks: { id: string; key: string | null; title: string; status: string; due_at: string | null }[];
};
export type WorkItem =
  | { state: "act"; kind: WorkKind; line: string; why: string; party: Party; since: string }
  | { state: "waiting"; party: Party; since: string; returnsAt: string }
  | { state: "none" };
export function workItem(f: ClaimFacts, now: Date): WorkItem;
export function sortRows<T extends { item: WorkItem }>(rows: T[]): T[]; // KIND_ORDER, then oldest `since`
```

**Algorithm** (the parts the tests alone would not fix):
1. `none` if closed/abandoned/`paid` (`claimStage(...) === "closed"`) or `intakePending`.
2. Try kinds in `KIND_ORDER`; first match wins. `imported` claims ignore `send`, `doToday` and `queueWaits` for `SEND_RULES` keys, and their `SEND_RULES` tasks altogether.
3. A due task (`due_at <= now`, status not `done`/`blocked`) makes a `task` row unless covered: by the insurer (`follow_up_insurer`, `follow_up_tp_insurer`, `follow_up_approval`) when `insurerOwesAnswer` and `insurerLastContact` is set; by the client when it is a `SEND_RULES` key with status `todo` and **not** in `doToday` with `escalation: false`; by the appraiser (`chase_appraiser`) when `appraiser` is set. Of several, the oldest due one.
4. No row: candidates for `returnsAt` = insurer contact + 7 days (when owed), each `queueWaits.returns_at`, appraiser base + 4 days, and every future `due_at` of a non-blocked, non-insurer/appraiser-covered task. Drop candidates that are not in the future. Any left → `waiting` until the earliest.
5. No candidate: base = latest of `activityAt` and `touches`; at 14 days → `no_update`, else `waiting` until base + 14 days.
6. Waiting party: insurer if owed; else client if not submitted and never sent, or `queueWaits` is non-empty; else appraiser if set; else `us`. `since`: that party's last contact, falling back to `activityAt`.

**Copy** (`copy.ts`, function per kind; `N ימים` uses "יום אחד" for 1):

| Kind | `line` | `why` |
|---|---|---|
| insurer_email | הגיע מייל מהמבטחת ומחכה לך | המייל הגיע {agoHe}. צריך לקרוא ולעדכן מה המבטחת ענתה. |
| docs_requested | `docsRequestedLine(note)` | המבטחת לא תמשיך עד שיישלחו ההשלמות. |
| rejected | המבטחת דחתה את התביעה | צריך להחליט אם לערער או להעביר לעורך דין. |
| ready_to_send | כל המסמכים הגיעו, אפשר לשלוח למבטחת | שום דבר לא חסר בתיק והוא עוד לא נשלח. |
| classify | הלקוח סיים למלא, צריך לאשר מסלול | בלי מסלול אי אפשר להכין את התביעה לשליחה. |
| insurer_silent | `nudgeHeadline(state)` | {התביעה נשלחה ב-dd/mm/yyyy. } + המילה האחרונה הייתה לפני N ימים. |
| client_call | הלקוח לא מגיב, עדיף להתקשר | נשלחו כבר 3 תזכורות או יותר ולא הגיע מסמך. |
| client_silent | `sendActionLine(...)` | התזכורת האחרונה נשלחה {agoHe}. / עוד לא נשלחה תזכורת. |
| appraiser_silent | דוח השמאי עוד לא הגיע | הקישור לשמאי נוצר ב-dd/mm/yyyy, ומאז לא התקבל דוח. |
| task | task title | המשימה הייתה אמורה להסתיים ב-dd/mm/yyyy. |
| no_update | אין תזוזה בתיק כבר N ימים | אף אחד לא חייב לנו תשובה, ולכן כדאי לבדוק מה הלאה. |

Dates use the Israeli calendar: export `ilDay` from `nudge.ts`, and `agoHe` is `activityAgo` from `dashboard/copy.ts`.

- [ ] **Step 1: Failing tests.** Fixtures at the top of the file: `NOW`, `d(n)` = ISO time n days before `NOW`, `NUDGE_10` (a `NudgeState` with `daysSilent: 10`), `SEND` (a `SendItem` for `chase_missing_docs`), `DO_CALL` (a `DoItem` with `escalation: true`). `facts(over)` builds a submitted `own_policy` claim created 3 days ago with no signals.

```ts
it.each([ // each kind on its own
  [{ handling: "sent", pendingEmailAt: d(1) }, "insurer_email"],
  [{ handling: "docs_requested" }, "docs_requested"],
  [{ handling: "rejected" }, "rejected"],
  [{ readyToSend: true }, "ready_to_send"],
  [{ claimType: "unknown" }, "classify"],
  [{ handling: "sent", insurerNudge: NUDGE_10, insurerLastContact: d(10) }, "insurer_silent"],
  [{ doToday: [DO_CALL] }, "client_call"],
  [{ send: SEND }, "client_silent"],
  [{ appraiser: { linkAt: d(4) } }, "appraiser_silent"],
  [{ tasks: [{ id: "m", key: null, title: "לבדוק עם המוסך", status: "todo", due_at: d(1) }] }, "task"],
  [{ createdAt: d(30), submittedAt: d(30), activityAt: d(14) }, "no_update"],
])("%o → %s", (over, kind) => expect(workItem(facts(over), NOW)).toMatchObject({ state: "act", kind }));
```

Plus one test each, asserting the exact result: every signal at once → `insurer_email`, and removing the winner each time walks `KIND_ORDER`; insurer 3 days silent with an overdue `follow_up_insurer` → `waiting`, party `insurer`, `returnsAt` = contact + 7 days; same claim with `insurerLastContact: null` → `task`; settlement with `route_approved` and an overdue `follow_up_repair` → `task`; appraiser touched yesterday with an overdue `chase_appraiser` → `waiting`/`appraiser`; `collect_private_report_docs` in `doToday` with `escalation: false` → `task`; overdue `chase_missing_docs` with a queue wait → `waiting`/`client`; imported claim with `send`, a call and client tasks → not `client_*` and not `task`; `blocked` overdue task → waits on the 14 days; a `no_update` touch today → `waiting`; `paid`, `closed`, `abandoned`, pending intake → `none`; `sortRows` puts 12 silent days before 8.

**The invariant:**

```ts
it("no open claim is ever forgotten", () => {
  for (const claimType of ["own_policy", "third_party_report", "third_party_settlement", "unknown"] as const)
    for (const handling of [null, ...HANDLING_STATUSES])
      for (const submittedAt of [null, d(2), d(60)])
        for (const lastContact of [null, d(1), d(6)])
          for (const taskStatus of [null, "todo", "blocked"])
            for (const age of [0, 13, 14, 400]) {
              const r = workItem(facts({ claimType, handling, submittedAt, insurerLastContact: lastContact, activityAt: d(age),
                tasks: taskStatus ? [{ id: "t", key: "follow_up_insurer", title: "מעקב", status: taskStatus, due_at: d(1) }] : [] }), NOW);
              if (handling === "paid") { expect(r.state).toBe("none"); continue; }
              expect(r.state).not.toBe("none");
              if (r.state === "waiting") expect(Date.parse(r.returnsAt)).toBeGreaterThan(NOW.getTime());
            }
});
```

`ready.test.ts`: false for `unknown`, for a sent claim, and with a blocking document missing; true when only a blocking milestone is open.

- [ ] **Step 2:** `npx vitest run src/lib/assistant src/lib/submission` → FAIL
- [ ] **Step 3:** Implement; the claim page's `submissionReady` uses `isReadyToSend`.
- [ ] **Step 4:** `npx vitest run && npx tsc --noEmit` → PASS
- [ ] **Step 5:** Commit `feat(assistant): worklist rules`

### Task 5: PR A

- [ ] **Step 1:** Run the full check list from Global Constraints; paste the outputs in the PR.
- [ ] **Step 2:** On dev, open one sent, one imported and one unsubmitted claim: the page looks as before, and the insurer reminder card still opens with the same text.
- [ ] **Step 3:** `doc-sync`, then open the PR. Its body states what changes for **every** business now: no call request right after a third reminder; imported claims stop offering a client reminder; no insurer reminder after a settlement approval; a status change restarts the insurer's wait.

---

# PR B — the panel

### Task 6: Loader and flag

**Files:** Create `lib/assistant/load.ts`; modify `lib/dashboard/flags.ts`; Test `lib/assistant/load.test.ts`, `lib/dashboard/flags.test.ts`

**Interfaces — Produces:**

```ts
// flags.ts — ASSISTANT_AGENT_IDS: comma-separated agents.id, spaces allowed; unset → false
export function assistantEnabled(agentId: string): boolean;

// load.ts
export type RowAction =
  | { type: "open"; href: string }
  | { type: "insurer" }
  | { type: "client"; phone: string; body: string; taskId: string; taskKey: string }
  | { type: "call"; phone: string }
  | { type: "appraiser"; body: string };
export type WorklistRow = {
  claim_id: string; client_name: string | null; insurer_label: string | null; track_label: string;
  item: WorkItem; action: RowAction;
};
/** Null = could not be loaded (a failed read of any source, or a null queue). */
export async function loadWorklist(i: { agentId: string; origin: string; queue: OutboundQueue | null; emailOn: boolean; now: Date }): Promise<WorklistRow[] | null>;
/** Pure: from one claim's raw rows to its row. Exported for tests. */
export function toRow(raw: ClaimSources, ctx: { origin: string; emailOn: boolean; now: Date }): WorklistRow;
```

`ClaimSources` (defined in `load.ts`) holds one claim's rows from each read below.

**Reads**, all with the service client filtered by `agent_id` or by the claim ids, all through `readAll` with a stable order: open claims (`SUBMISSION_CLAIM_COLUMNS` plus status, dates, handling, phone, plate, `intake_pending`); active `claim_documents` through `activeDocuments`; `generated_forms` newest first; `third_parties`; `tasks` not done; `claim_emails` without the text body; `claim_events` of types `submission_confirmed`, `insurer_nudged`, `assistant_action`; `claim_shares` not revoked, not expired, `doc_ids` null. Claim ids go in chunks of 100 per `.in()`, so the URL stays short. The checklist comes from `buildSubmission(...).checklist`, as on the claim page.

**Facts the loader must gate:** `insurerNudge` is `nudgeState(...)` only when `insurerOwesAnswer`, else null; `pendingEmailAt` uses `isPendingEmail`; `appraiser` is null once an active `appraiser_report` exists; `activityAt` is computed as in `composeDashboard` (created, submitted, last upload, last inbound email, status change).

**Actions:** `insurer` only when `emailOn` and `allowedRecipients(emails, confirmed)` is non-empty; `client`/`call` only when `waPhone(phone)` is not null; `appraiser` always; everything else `open`. `ready_to_send` opens `/dashboard/{id}?tab=send`; the rest open `/dashboard/{id}`.

**Appraiser text:** `שלום,\nמתי צפוי להיות מוכן דוח השמאות לרכב {plate}?\nאפשר להעלות אותו ישירות כאן: {origin}/s/{token}\nתודה!` (without a plate: `מתי צפוי להיות מוכן דוח השמאות?`).

- [ ] **Step 1: Failing tests.** Flag: unset, empty, one id, a list with spaces, an id not listed. `toRow`: a silent insurer with email on and a confirmed address → `insurer`; without email, and without an address → `open` with the kind unchanged; client without a phone → `open`; ready claim → the send tab; expired link or one with `doc_ids` → no appraiser row; an uploaded `appraiser_report` → no appraiser row; an email with `match_method: "auto_ack"` → no `insurer_email`. `loadWorklist` with a fake client (pattern: `app/api/claims/existing/route.test.ts`): **for each table in turn, an error on that read → null**; `queue: null` → null; 1,200 events are all seen.
- [ ] **Step 2:** `npx vitest run src/lib/assistant src/lib/dashboard` → FAIL
- [ ] **Step 3:** Implement. Catch at the top of `loadWorklist`, `console.error` with the table name, return null.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(assistant): load the worklist`

### Task 7: The table agrees with the panel

**Files:** Modify `lib/dashboard/compose.ts`, `lib/dashboard/list.ts`, `app/dashboard/Pager.tsx`, `app/dashboard/ClaimsList.tsx`; Test `lib/dashboard/compose.test.ts`, `lib/dashboard/list.test.ts`

**Interfaces — Produces:** `composeDashboard` input gains `worklist?: Map<string, WorkItem> | null`; `parseStageFilter(raw, opts?: { needsYou?: boolean })` returns `"all"` for `needs_you` when `needsYou === false`; `useUrlStage(needsYou: boolean)`; `ClaimsList` gains prop `showNeedsYou: boolean`.

- [ ] **Step 1: Failing tests.** With a worklist: `act` → `needs_action: true` and `action_line` = the item's line; `waiting` on a claim with an overdue follow-up in `doToday` → `needs_action: false`, no `also_line`, and `action_line` is the handling line ("נשלחה ל…"), not "תורך: …"; a claim missing from the map → `needs_action: false`. Without a worklist (undefined or null) → every existing test unchanged. `parseStageFilter("needs_you", { needsYou: false })` → `"all"`; without options → `"needs_you"`.
- [ ] **Step 2:** `npx vitest run src/lib/dashboard` → FAIL
- [ ] **Step 3:** Implement: for `waiting`, treat the claim's `send` and `doToday` as empty. `ClaimsList` leaves the chip out when `showNeedsYou` is false.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(dashboard): list follows the worklist when the panel is on`

### Task 8: `AssistantPanel` and PR B

**Files:** Create `app/dashboard/AssistantPanel.tsx`; modify `lib/assistant/copy.ts`, `app/dashboard/page.tsx`

**Interfaces — Produces:** `AssistantPanel({ rows, nowIso }: { rows: WorklistRow[] | null; nowIso: string })`, a client component. Pure helper in `worklist.ts`: `panelView(rows: WorklistRow[]): { act: WorklistRow[]; waiting: WorklistRow[] }`, `act` sorted, `waiting` without party `us`.

**Copy:** title `העוזר שלך היום`; count `N תיקים דורשים טיפול` / `תיק אחד דורש טיפול`; `להציג את כל ה-N` / `להציג פחות`; `N תיקים מחכים לתשובה` / `תיק אחד מחכה לתשובה`; `אם לא תגיע תשובה, התיק יחזור לרשימה למעלה לבד.`; waiting row `מחכה ללקוח` / `מחכה למבטחת` / `מחכה לשמאי` · `עדכון אחרון {agoHe}`; empty and failed lines exactly as in the spec. Buttons: `לפתוח את המייל`, `להשלים למבטחת`, `להחליט על המשך`, `לבדוק ולשלוח`, `לאשר מסלול`, and `לפתוח את התיק` for the rest.

- [ ] **Step 1:** Failing test for `panelView`: order, `us` left out of `waiting`, `none` in neither.
- [ ] **Step 2:** `npx vitest run src/lib/assistant` → FAIL; implement the helper → PASS.
- [ ] **Step 3:** Build the panel to the spec's "What she sees" and the mock-up: three rows, then expand; the client's name links to the claim; the button drops under the text below `md`; the waiting block is a closed `<details>`, hidden at zero.
- [ ] **Step 4:** `page.tsx`: when `assistantEnabled(agentRow.id)`, load the worklist after the queue (`emailOn` = `loadEmailFeature(...) !== null`), pass the map to `composeDashboard`, render the panel between `IntakeInbox` and `ClaimsList`. Null → the panel shows the failed line and `composeDashboard` gets no worklist. With no claims at all, no panel.
- [ ] **Step 5:** By hand on dev, with the test agent's id in `ASSISTANT_AGENT_IDS`, at desktop and 375px: rows, expand, waiting, empty, `?stage=needs_you`, a forced read failure; then unset the variable and compare with `main`.
- [ ] **Step 6:** Commit, full checks, `doc-sync` (documents `ASSISTANT_AGENT_IDS`), PR.

---

# PR C — the drawer

### Task 9: The route

**Files:** Create `app/api/claims/[id]/assistant/route.ts`; modify `lib/handling/nudge-draft.ts`; Test `app/api/claims/[id]/assistant/route.test.ts`

**Interfaces — Produces:**
- `GET /api/claims/[id]/assistant` → `200 { draft: NudgeDraft | null }`. `null` = no longer due.
- `POST /api/claims/[id]/assistant`, body `{ kind: ActionKind, how: ActionHow }` → `{ ok: true }`. The server derives `party`.
- `loadNudgeDraft(supabase, claimId, businessName): Promise<NudgeDraft | null>` in a new `lib/handling/nudge-load.ts`, so `nudge-draft.ts` stays pure. It throws when a read fails.

- [ ] **Step 1: Failing tests:** 401 signed out; 404 on a claim RLS hides; 400 on an unknown kind; 409 on a closed or abandoned claim; `handled` + `insurer_silent` inserts `{ kind, party: "insurer", how: "handled" }` and moves the open `follow_up_insurer` task to now + 7 days; a settlement claim gets the event and no task update; `sent` + `insurer_silent` never touches tasks; nothing is ever written to `outbound_events`; a failed event insert → 500 and no task update; a failed task update → 200 and `reportError`; GET returns null after a reminder sent today, and 500 (not null) when the read fails.
- [ ] **Step 2:** `npx vitest run "src/app/api/claims/[[]id]/assistant"` → FAIL
- [ ] **Step 3:** Implement: ownership through the RLS client, writes through the service client, as in `outbound/events/route.ts`. Await `params`.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(assistant): record what she handled`

### Task 10: The drawer and "כבר טיפלתי בזה"

**Files:** Create `app/dashboard/AssistantDrawer.tsx`, `lib/assistant/send.ts`; modify `app/dashboard/AssistantPanel.tsx`, `app/dashboard/[id]/ComposeEmail.tsx`, `lib/assistant/copy.ts`; Test `lib/assistant/send.test.ts`

**Interfaces — Produces:**

```ts
// send.ts
/** Opens WhatsApp at most once, synchronously, then logs. A second call after a failed log only logs. */
export function whatsappSender(deps: { open: (href: string) => void; log: () => Promise<boolean> }):
  (href: string) => Promise<boolean>;
```

- `ComposeEmail` gains `bare?: boolean` (hides the attachment controls) and `onSent?: () => void` (called instead of `onClose` after a 200). Everything about its idempotency key and its 409/502 handling stays.

- [ ] **Step 1: Failing test**

```ts
it("a retry after a failed log does not open WhatsApp again", async () => {
  const open = vi.fn(); const log = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const send = whatsappSender({ open, log });
  const first = send("https://wa.me/1");
  expect(open).toHaveBeenCalledTimes(1);   // before any await, or the popup blocker eats it
  expect(await first).toBe(false);
  expect(await send("https://wa.me/1")).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2:** Run it → FAIL; implement → PASS.
- [ ] **Step 3:** Build the drawer: from the side, full width below `md`, `role="dialog"`, focus moves in and returns, Escape and backdrop close it unless sending (pattern: `[id]/DeleteClaimButton.tsx`). Content in the spec's order. **The open row is copied into the panel's state**, so a refresh that removes the row does not unmount the drawer or lose her text.
  - `insurer`: GET the draft (loading, failure with retry). Null → `כבר אין צורך בתזכורת. הרשימה מתעדכנת.` and refresh. Else `ComposeEmail` with `bare`, `nudge`, the draft's body, and reply or new mode (`recipients: [recipient]`); after a 200, POST `sent` best-effort.
  - `client`: textarea; on send `waHref(phone, text)`, log to `/api/outbound/events` (`claim_id, task_id, task_key, kind: "sent", body`), then POST `sent` best-effort.
  - `appraiser`: textarea; `https://wa.me/?text=…`; the log is the POST `sent`, which is his only record, so it must succeed.
  - `call`: the phone as a `tel:` link and no text; the primary button is `התקשרתי ללקוח`, which posts `handled`.
- [ ] **Step 4:** Copy: `למה עכשיו?`, `אם לא תגיע תשובה, נזכיר לך לבד.`, `כבר טיפלתי בזה`, buttons `לשלוח תזכורת` / `לכתוב ללקוח` / `לכתוב לשמאי` / `להתקשר ללקוח`; after a send `נשלח. אם לא תגיע תשובה, התיק יחזור לרשימה.`; after handled `נרשם. אם לא יהיה חדש, התיק יחזור לרשימה.`; failed log `הרישום נכשל. נסו שוב, ההודעה לא תישלח פעמיים.` Then `router.refresh()`.
- [ ] **Step 5:** `כבר טיפלתי בזה` posts `handled`. It is in the drawer for reminders, and on the row itself for `no_update` and for a silence kind whose action is `open`.
- [ ] **Step 6:** `npx vitest run && npx tsc --noEmit` → PASS. Commit `feat(assistant): reminder drawer`

### Task 11: Verify and PR C

- [ ] **Step 1:** By hand on dev, desktop and 375px, **to test addresses and numbers only**: each reminder kind sent; handled; the row leaves and "מחכים לתשובה" goes up; text survives switching tabs mid-edit; the insurer reminder sent from a second tab → the "no longer needed" line; a client without a phone; a business without email; logging blocked in devtools → retry does not reopen WhatsApp.
- [ ] **Step 2:** On the claim page after "handled": the next action no longer asks to update the insurer's status.
- [ ] **Step 3:** Full checks, `doc-sync` (event type in `docs/architecture.md`, route and module in `docs/app-map.md`, flag in `docs/status.md`), PR.
- [ ] **Step 4:** Handoff note in the PR: no migration; to turn it on for the second garage, add its `agents.id` to `ASSISTANT_AGENT_IDS` in Vercel and redeploy, after its clerk has seen the mock-up. The first garage stays off.
