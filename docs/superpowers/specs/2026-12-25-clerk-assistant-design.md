# Clerk assistant on the claims list: design

**Date:** 2026-12-25 · **Status:** approved 2026-12-28 · **Plan:** `docs/superpowers/plans/2026-12-28-clerk-assistant.md` · **Area:** `web/src/app/dashboard/`
**Mock-up:** <https://claude.ai/artifact/HrAH8TvNxu3zZ3DzqnEmKW> (private; the simplified version, chosen by the user over two earlier ones)
**Builds on:** `2026-08-09-outbound-queue-design.md`, `2026-10-31-unified-claims-list-design.md`, `2026-11-30-reply-from-claim-design.md`, and the insurer reminder (PR #198, `lib/handling/nudge.ts`).

## Intent

The clerk (פקידה) carries dozens of open claims, and it is on her to remember which one needs something, which one is stuck and why, and whom to chase. The user wants the system to carry that: she opens the claims page, sees what to do now, clicks, checks the text, sends. Everything else comes back **by itself** when an answer arrives or when none does.

The user's rule for every call below: **as simple as possible for the person using it.** A return-date picker was designed, shown, and rejected as noise ("the system should know by itself").

Evidence: a Tel Aviv garage (2026-12-20) said chasing insurers that don't answer is most of the clerk's work on third-party claims. **Nobody at a pilot garage has asked for this panel or seen the mock-up yet.** See Rollout.

## Goals

1. A short panel above the claims list: what needs her now, one line of reason and one button per claim.
2. Reminders to clients, insurers and appraisers go out from the list, with the text already written and editable.
3. Automatic return: a claim leaves the panel when she acts, and comes back on an answer or on silence. She never sets a date.
4. No open claim is ever forgotten: each one is either in the panel or waiting for a named reason (see Invariant).
5. One pure function decides "whose move is it, and why", so the later chat and MCP give the same answer as the screen.

## Non-goals

- **Chat** (phase 2) and **an MCP server for outside assistants** (phase 3). Chat also needs the privacy notice to name Anthropic first.
- Any model call. Reasons and texts come from rules and templates. Nothing new is sent to Anthropic.
- Unattended sending. Every message is sent by her click.
- Date pickers, snooze, categories, progress bars, "handled today" counts.
- Replying to an insurer's email from the panel; that stays in the claim (see "What the button does").
- Redesigning the claim page (only the two alignment fixes under Data), changing the task engine's rules, or the old morning brief (`BRIEF_ENABLED` stays off).

## Anti-goals

- **A false all-clear.** If the data failed to load, the panel must say so. "הכול מטופל" may only mean it.
- **A list she can't empty.** Work she did by phone must be clearable, or she stops trusting the list.
- **A second morning brief.** A pilot clerk rejected that panel on 2026-09-27 because it described claims without fitting her work. Every row here must be something she can do. No row, no text.
- **Two answers.** The panel, the red dot and the claim page must not disagree about whether a claim needs her.

## Approaches

1. **Panel at the top of the existing claims page** (chosen by the user). No new place to visit; it replaces the "צריך אותך" chip.
2. A separate "היום שלי" page. More room, but another place to remember, which is how the brief lost.
3. Chat first. She would have to know what to ask, and a forgotten claim is the one she won't ask about.

**This reverses one decision from 2026-10-31:** "the list is a router, not a workbench; no actions on the list". Reminders now go out from the panel. The table below keeps the old rule: its rows only open claims.

## What she sees

```
העוזר שלך היום                                   6 תיקים דורשים טיפול
┌────────────────────────────────────────────────────────────────┐
│ אבי מזרחי                                      [לשלוח תזכורת]  │
│ אין תשובה מהמבטחת כבר 12 ימים                                  │
│ הפניקס · צד ג׳ — דוח                                           │
└────────────────────────────────────────────────────────────────┘
  … up to 3 rows …
  להציג את כל ה-6
  ───────────────
  14 תיקים מחכים לתשובה
```

- **Three rows**, then "להציג את כל ה-N". The client's name opens the claim.
- **"N תיקים מחכים לתשובה"** expands to names, whom each is waiting for, and the last update. No buttons and no dates. One sentence on top: "אם לא תגיע תשובה, התיק יחזור לרשימה למעלה לבד."
- **Nothing to do:** one line, "הכול מטופל. כשיהיה משהו לעשות, הוא יופיע כאן."
- **Load failed:** "לא הצלחנו לטעון את הרשימה. רעננו את הדף." The table still renders.
- **The "צריך אותך" chip goes away** for businesses with the panel. An old `?stage=needs_you` link falls back to "הכל". The red dot stays in the table and is driven by the same function.
- The garage intake block (`IntakeInbox`) stays above the panel. Pending intakes are not in the panel.
- Works on a phone: the button drops under the text.

### The drawer (reminders only)

Opens from the side (full width on a phone):
1. Client, insurer, and the reason line.
2. **"למה עכשיו?"**: one or two sentences of fact (sent on which date, last word when, how many reminders).
3. **The text, editable**, and who it goes to.
4. "אם לא תגיע תשובה, נזכיר לך לבד."
5. One primary button, and a small link: **"כבר טיפלתי בזה"**.

## Rules

A pure module, `web/src/lib/assistant/worklist.ts`: facts about one claim and `now` in, one result out:

- `act`: `{ kind, line, why, party, since }`
- `waiting`: `{ party, since, returnsAt }`; `returnsAt` is always set
- `none`: closed or abandoned, or a pending garage intake

**One row per claim.** The first match in this order wins. That is also the panel's order, and inside a kind the longest-waiting claim comes first:

| # | Kind | When | Button |
|---|---|---|---|
| 1 | `insurer_email` | an inbound email waits for her (`isPendingEmail`) | לפתוח את המייל → claim |
| 2 | `docs_requested` | handling status `docs_requested` | להשלים למבטחת → claim |
| 3 | `rejected` | handling status `rejected` | להחליט על המשך → claim |
| 4 | `ready_to_send` | everything blocking is done, track known, not sent (same test as `submissionReady` on the claim page) | לבדוק ולשלוח → send tab |
| 5 | `classify` | client submitted, track still `unknown` | לאשר מסלול → claim |
| 6 | `insurer_silent` | `nudgeState` returns a state: 7 days with no word either way. Not on a settlement claim in status `sent` once `route_approved` is ticked: the insurer already answered that request. Once the claim is approved-awaiting-payment or in appeal, the insurer owes an answer again | לשלוח תזכורת → drawer |
| 7 | `client_call` | 3 reminders with nothing back (`MAX_SENDS_BEFORE_CALL`) and the rule's wait has passed since the last one | להתקשר ללקוח → drawer with the phone number, no text |
| 8 | `client_silent` | the outbound queue proposes a client message | לכתוב ללקוח → drawer |
| 9 | `appraiser_silent` | an active appraiser link, no active `appraiser_report`, 4 days since the link was created or last touched | לכתוב לשמאי → drawer |
| 10 | `task` | any other due task, manual ones included; not `blocked` ones, and not one a wait already covers (next table) | לפתוח את התיק → claim |
| 11 | `no_update` | none of the above, nobody to wait for, no future-dated task, and 14 days since `activity_at` or the last touch | לפתוח את התיק → claim |

- **A task never brings back a claim that is inside a wait.** Otherwise she sends a reminder and the same claim returns at once as an overdue task:

| Wait | Tasks it covers |
|---|---|
| insurer (rule 6) | `follow_up_insurer`, `follow_up_tp_insurer`, `follow_up_approval`, while the status is in `AWAITING_INSURER` and rule 6 has a date to count from |
| client (7, 8) | every key in `SEND_RULES` |
| appraiser (9) | `chase_appraiser`, and on the third-party report track `collect_private_report_docs` when nothing in it can be asked of the client, while the 4 days are running |

- In effect own-policy claims come back after 7 days here, not 14.
- **A status change counts as contact.** If she records an approval by phone, the insurer's wait starts from `handling_status_changed_at`, not from a send 40 days ago. The same date is the fallback for old claims with no recorded send. If there is no date at all, the follow-up task is not covered and makes the row.
- **After `route_approved` on a settlement claim still in `sent`**, its garage and repair tasks drive the rows (rule 10).
- **Client timing is unchanged:** each rule in `outbound/rules.ts` keeps its own wait (2 to 4 days).
- **Manual tasks are new to "needs you".** She wrote them for herself, so a due one belongs here.
- **Claims added after they were sent** (`isImportedClaim`) never produce rows 7 and 8, and their client tasks do not fall to rule 10 either. The claim page only half does this today (`pendingSend` is not filtered); see Data.
- All day counts live as named constants in one file. They are our assumptions, to be tuned with the garage.
- No weekend shifting: the list is computed when she opens the page, so a claim that came due on Friday is there on Sunday.

### Invariant: nothing is forgotten

Every open claim is `act` or `waiting`, and every `waiting` has a `returnsAt`: the end of a silence wait, the next dated task, or 14 days after the last activity. A claim whose only tasks are `blocked` returns through that last one. This is a unit test over every track × stage × handling status, not a hope.

`waiting` parties: the client (not submitted, or documents asked for), the insurer (`AWAITING_INSURER`), the appraiser (active link), or `us` when nobody outside owes an answer. Only the first three are counted in "N תיקים מחכים לתשובה"; `us` claims are in the table as always, and come back on their date.

## What the button does

- **Reminders (6, 8, 9) open the drawer.** Everything else opens the claim at the right place, because the work needs the claim: reading the email and setting a status, choosing attachments, confirming a track. The mock-up shows a drawer for these too; that was a demo shortcut.
- **Insurer:** the existing send route with `nudge: true`, so recipient rules, threading, idempotency and the duplicate guard stay as they are. The text is `nudgeBody`. The drawer shows the recipient address before she sends. If the business has no email set up, or the claim has no confirmed address, the button is "לפתוח את התיק" and "כבר טיפלתי בזה" is offered in the drawer's place on the row.
- **Client:** WhatsApp through `wa.me` with the edited text, logged to `/api/outbound/events` as today. `window.open` must run before any `await`, or the popup blocker eats it (see `ReminderButton`).
- **Appraiser:** WhatsApp without a number (`https://wa.me/?text=…`), as in `ShareWithAppraiser`; she picks the contact. We store no appraiser phone. The text asks when the report is expected and includes the existing link.
- After a send the row leaves the panel and a short message confirms it: "נשלח. אם לא תגיע תשובה, התיק יחזור לרשימה."

For WhatsApp we only know that she tapped, not that she sent. If she didn't, the claim comes back after the normal wait. Accepted: the cost is a few days, and asking "did you send it?" every time is noise.

### "כבר טיפלתי בזה"

Offered on the silence kinds (6 to 9), where she may have phoned instead, and on `no_update` (on the row), which has nothing else to finish. It restarts that wait exactly as a sent reminder would, but does not count as a reminder.

- **It covers the party, not one message.** She called the client, so every client rule on the claim waits again, each for its own number of days.

- Not offered on 1 to 5 and 10. Those clear when the thing itself is done: the email marked handled, the claim marked as sent outside the app, the task closed. All of these exist in the claim today.
- Known gap: an engine task cannot be marked done by hand (deliberate, see the tasks route), so `task` rows for engine tasks clear by doing the step, or by postponing or blocking it in the claim.

## Data

**No migration.** One new `claim_events` type:

`assistant_action`, payload `{ kind, party, how: "sent" | "handled" }`, written by a new `POST /api/claims/[id]/assistant` for "handled", and by the client after a successful send for "sent".

- `how: "handled"` is a **touch**: the silence rules count from the latest of their existing signals and this one.
- `how: "sent"` is usage data only. The existing records (`outbound_events`, `insurer_nudged`, `claim_emails`) remain the truth about sends.
- **Do not record "handled" as `outbound_events.kind = 'skipped'`.** The skip rate decides whether client reminders may ever become automatic, and this would corrupt it.
- For the insurer, "handled" also moves the open follow-up task to now + 7 days, as the reminder send already does. Settlement claims have no follow-up key, so there the touch alone carries the wait.
- The appraiser has no send record today, so for him `sent` is also a touch.

**Changes to existing code this requires:**
- `buildQueue`: check the wait **before** the "3 reminders, call" escalation. Today the escalation ignores the wait, so the row would stay up right after the third reminder and after she called. It also takes the new touches as input.
- `nudgeState`: count touches and `handling_status_changed_at` as contact.
- **Claim page alignment, two fixes:** `handlingOverdue` (`[id]/page.tsx`) must not fire on "14 days in this status" when a reminder or touch is more recent, or the page asks for action while the panel waits; and imported claims get no `pendingSend`.
- The insurer reminder's assembly (state, text, recipient, thread) moves out of `[id]/page.tsx` into a shared server function used by both the claim page and the drawer.
- `composeDashboard`: `needs_action` comes from `worklist.ts` when the panel is on.

**Loading:** the list is computed on the server with the page, from batched queries, with no query per claim. Drawer content for the insurer (recipient, thread) loads when the drawer opens. A failed read of any source that could hide a row counts as "load failed", not as "no rows".

## Rollout

1. **Before building:** show the mock-up to the clerk at the second pilot garage. Let her click without explanation; ask what she did yesterday with a stuck claim. If she says the list alone is enough, stop at rows that open the claim and drop the drawer.
2. **Per business, off by default:** env `ASSISTANT_AGENT_IDS` (comma-separated `agents.id`). When off, the page looks as it does today, chip included. The queue and claim-page fixes under Data apply to everyone: they correct existing behaviour (today a claim keeps asking for a phone call right after the clerk made one). The first garage pays for forms only and asked for a simpler screen, so it stays off there.
3. **Build order**, each its own PR: (a) `worklist.ts`, its tests, and the queue and nudge changes; (b) the panel with rows that open the claim; (c) the drawer and "כבר טיפלתי בזה".

**It works if**, after two weeks at the garage: she sends most reminders from the panel (`assistant_action` against all reminders), and no claim awaiting an insurer has been silent for more than 14 days without a reminder. **Reconsider if** she scrolls past it to the table, or "handled" outnumbers "sent" by a lot; that means she is clearing noise.

## Testing

- `worklist.ts`: each kind, the order between them, the invariant above, touches restarting each wait, suppressed follow-up tasks, imported claims.
- `buildQueue`: wait before escalation, and escalation returning after the wait.
- The route: ownership, unknown kind, closed claim.
- By hand on dev, desktop and 375px: send, handled, empty, load failure, a business without email, panel off.

## My calls, for the user to check

1. The panel replaces the "צריך אותך" chip.
2. Waits: 7 days insurer, 4 appraiser, 2 to 4 client (unchanged), 14 with no movement at all.
3. Only reminders are sent from the panel; everything else opens the claim.
4. A phone call to the client restarts all client reminders on that claim.
5. Recording a status change restarts the insurer's wait.
6. Off by default, enabled per garage. The small fixes under Data go to everyone.

## Left to the builder

Component split, drawer markup, loading states, exact copy where not quoted above, and the shape of the batched queries.
