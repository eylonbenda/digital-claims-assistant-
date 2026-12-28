import { describe, expect, it } from "vitest";
import type { NudgeState } from "@/lib/handling/nudge";
import { HANDLING_STATUSES } from "@/lib/handling/types";
import type { DoItem, SendItem } from "@/lib/outbound/queue";
import { KIND_ORDER } from "./actions";
import { sortRows, workItem, type ClaimFacts, type WorkItem } from "./worklist";

const NOW = new Date("2026-12-28T08:00:00Z");
const DAY_MS = 86_400_000;
const d = (n: number) => new Date(NOW.getTime() - n * DAY_MS).toISOString();

const NUDGE_10: NudgeState = { daysSilent: 10, daysSinceSent: 10, sentAt: d(10), nudgesSoFar: 0 };
const SEND: SendItem = {
  claim_id: "c1", task_id: "t1", task_key: "chase_missing_docs", client_name: "דנה כהן", tier: null, reason: null,
  overdue_days: 1, body: "שלום דנה", href: null, doc_labels: ["רישיון נהיגה"], last_sent_at: null,
};
const DO_CALL: DoItem = {
  claim_id: "c1", client_name: "דנה כהן", title: "הלקוח לא מגיב", due_at: d(9), overdue_days: 9,
  escalation: true, task_id: "t1", task_key: "chase_missing_docs",
};
const task = (key: string | null, due_at: string | null, status = "todo", title = "מעקב", id = "t1") =>
  ({ id, key, title, status, due_at });
const wait = (since: string, returns_at: string) => ({ claim_id: "c1", since, returns_at });

function facts(over: Partial<ClaimFacts> = {}): ClaimFacts {
  return {
    status: "checklist_active", intakePending: false, imported: false,
    claimType: "own_policy", checklistState: {}, handling: null, handlingChangedAt: null,
    createdAt: d(3), submittedAt: d(3), activityAt: d(3),
    readyToSend: false, docsRequestNote: null, pendingEmailAt: null,
    insurerNudge: null, insurerLastContact: null,
    send: null, doToday: [], queueWaits: [],
    appraiser: null, appraiserTouches: [], touches: [], tasks: [],
    ...over,
  };
}
const item = (over: Partial<ClaimFacts>) => workItem(facts(over), NOW);

describe("workItem: each kind", () => {
  it.each<[Partial<ClaimFacts>, string]>([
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
  ])("%o → %s", (over, kind) => expect(item(over)).toMatchObject({ state: "act", kind }));

  it.each<[string, Partial<ClaimFacts>, Partial<WorkItem>]>([
    ["insurer_email", { handling: "sent", pendingEmailAt: d(2) }, {
      line: "הגיע מייל מהמבטחת ומחכה לך", why: "המייל הגיע לפני 2 ימים. צריך לקרוא ולעדכן מה המבטחת ענתה.",
      party: "us", since: d(2),
    }],
    ["docs_requested", { handling: "docs_requested", handlingChangedAt: d(1), docsRequestNote: "צילום רישיון" }, {
      line: "המבטחת ביקשה השלמות: צילום רישיון", why: "המבטחת לא תמשיך עד שיישלחו ההשלמות.", party: "us", since: d(1),
    }],
    ["rejected", { handling: "rejected" }, {
      line: "המבטחת דחתה את התביעה", why: "צריך להחליט אם לערער או להעביר לעורך דין.", party: "us", since: d(3),
    }],
    ["ready_to_send", { readyToSend: true }, {
      line: "כל המסמכים הגיעו, אפשר לשלוח למבטחת", why: "שום דבר לא חסר בתיק והוא עוד לא נשלח.", party: "us", since: d(3),
    }],
    ["classify", { claimType: "unknown", submittedAt: d(2) }, {
      line: "הלקוח סיים למלא, צריך לאשר מסלול", why: "בלי מסלול אי אפשר להכין את התביעה לשליחה.", party: "us", since: d(2),
    }],
    ["insurer_silent", { handling: "sent", insurerNudge: NUDGE_10, insurerLastContact: d(10) }, {
      line: "אין תשובה מהמבטחת כבר 10 ימים", why: "התביעה נשלחה ב-18/12/2026. המילה האחרונה הייתה לפני 10 ימים.",
      party: "insurer", since: d(10),
    }],
    ["insurer_silent, send date unknown", { handling: "sent", insurerNudge: { ...NUDGE_10, sentAt: null } }, {
      why: "המילה האחרונה הייתה לפני 10 ימים.", since: d(3),
    }],
    ["client_call", { doToday: [DO_CALL], tasks: [task("chase_missing_docs", d(9))] }, {
      line: "הלקוח לא מגיב, עדיף להתקשר", why: "נשלחו כבר 3 תזכורות או יותר ולא הגיע מסמך.", party: "client", since: d(9),
    }],
    ["client_silent, never reminded", { send: SEND, tasks: [task("chase_missing_docs", d(1))] }, {
      line: "מחכים לרישיון נהיגה מהלקוח · טרם נשלחה תזכורת", why: "עוד לא נשלחה תזכורת.", party: "client", since: d(1),
    }],
    ["client_silent, reminded", { send: { ...SEND, last_sent_at: d(4) } }, {
      line: "מחכים לרישיון נהיגה מהלקוח · תזכורת אחרונה לפני 4 ימים", why: "התזכורת האחרונה נשלחה לפני 4 ימים.", since: d(4),
    }],
    ["appraiser_silent", { appraiser: { linkAt: d(9) }, appraiserTouches: [d(5), d(7)] }, {
      line: "דוח השמאי עוד לא הגיע", why: "הקישור לשמאי נוצר ב-19/12/2026, ומאז לא התקבל דוח.",
      party: "appraiser", since: d(5),
    }],
    ["task", { tasks: [task(null, d(1), "todo", "חדש"), task(null, d(5), "in_progress", "ישן", "t2")] }, {
      line: "ישן", why: "המשימה הייתה אמורה להסתיים ב-23/12/2026.", party: "us", since: d(5),
    }],
    ["no_update", { activityAt: d(30), touches: [d(20), d(25)] }, {
      line: "אין תזוזה בתיק כבר 20 ימים", why: "אף אחד לא חייב לנו תשובה, ולכן כדאי לבדוק מה הלאה.", party: "us", since: d(20),
    }],
  ])("%s: text, party and since", (_name, over, want) => expect(item(over)).toMatchObject({ state: "act", ...want }));

  it("the most overdue call sets the date", () => {
    const calls = [{ ...DO_CALL, task_id: "a", overdue_days: 2 }, { ...DO_CALL, task_id: "b", overdue_days: 6 }];
    const tasks = [task("chase_missing_docs", d(2), "todo", "א", "a"), task("get_tp_insurer", d(6), "todo", "ב", "b")];
    expect(item({ doToday: calls, tasks })).toMatchObject({ kind: "client_call", since: d(6) });
  });

  it("a late-evening due date is that Israeli day", () =>
    expect(item({ tasks: [task(null, "2026-12-20T22:30:00Z")] })).toMatchObject({
      why: "המשימה הייתה אמורה להסתיים ב-21/12/2026.",
    }));
});

describe("workItem: order", () => {
  it("the first kind wins, all the way down", () => {
    let f = facts({
      handling: "docs_requested", pendingEmailAt: d(1), readyToSend: true, claimType: "unknown", submittedAt: d(30),
      insurerNudge: NUDGE_10, insurerLastContact: d(10), doToday: [DO_CALL], send: SEND,
      appraiser: { linkAt: d(10) }, tasks: [task(null, d(1))], activityAt: d(30),
    });
    const seen: string[] = [];
    const step = (over: Partial<ClaimFacts>) => {
      const r = workItem(f, NOW);
      seen.push(r.state === "act" ? r.kind : r.state);
      f = { ...f, ...over };
    };
    step({ pendingEmailAt: null });
    step({ handling: "rejected" });
    step({ handling: null });
    step({ readyToSend: false });
    // Classify needs an unsent claim and a silent insurer a sent one: one step swaps them.
    step({ handling: "sent" });
    step({ insurerNudge: null, insurerLastContact: null });
    step({ doToday: [] });
    step({ send: null });
    step({ appraiser: null });
    step({ tasks: [] });
    step({});
    expect(seen).toEqual(KIND_ORDER);
  });

  it("classify only after the client submitted", () =>
    expect(item({ claimType: "unknown", submittedAt: null })).toMatchObject({ state: "waiting", party: "client" }));
});

describe("workItem: waits", () => {
  const sent = { handling: "sent", insurerLastContact: d(3), tasks: [task("follow_up_insurer", d(1))] } as const;

  it("an overdue follow-up does not break the insurer's wait", () =>
    expect(item({ ...sent, tasks: [...sent.tasks] })).toEqual({ state: "waiting", party: "insurer", since: d(3), returnsAt: d(-4) }));

  it.each(["follow_up_tp_insurer", "follow_up_approval"])("%s is covered too", (key) =>
    expect(item({ ...sent, tasks: [task(key, d(1))] })).toMatchObject({ state: "waiting", party: "insurer" }));

  it("with no date to count from, the follow-up makes the row", () =>
    expect(item({ ...sent, insurerLastContact: null, tasks: [...sent.tasks] })).toMatchObject({ kind: "task", since: d(1) }));

  it("another due task shows even while the insurer owes an answer", () =>
    expect(item({ ...sent, tasks: [...sent.tasks, task(null, d(2), "todo", "לבדוק", "m")] })).toMatchObject({ kind: "task", line: "לבדוק" }));

  it("the insurer's wait does not run past its 7 days", () =>
    // Contradictory facts: 10 silent days and no nudge. The row must not vanish.
    expect(item({ ...sent, insurerLastContact: d(10), tasks: [...sent.tasks] })).toMatchObject({ kind: "task" }));

  it("contradictory facts with no task still return on a future date", () =>
    expect(item({ handling: "sent", insurerLastContact: d(10) })).toEqual({
      state: "waiting", party: "insurer", since: d(10), returnsAt: d(-11),
    }));

  it("an approved settlement is driven by its own tasks", () => {
    const settled = {
      claimType: "third_party_settlement", handling: "sent", checklistState: { route_approved: true },
      insurerLastContact: d(10), insurerNudge: NUDGE_10,
    } as const;
    expect(item({ ...settled, tasks: [task("follow_up_repair", d(1))] })).toMatchObject({ kind: "task" });
    expect(item({ ...settled })).toEqual({ state: "waiting", party: "us", since: d(3), returnsAt: d(-11) });
  });

  it("an approved but unpaid settlement still chases the insurer", () =>
    expect(item({
      claimType: "third_party_settlement", handling: "approved_awaiting_payment",
      checklistState: { route_approved: true }, insurerNudge: NUDGE_10, insurerLastContact: d(10), activityAt: d(20),
    })).toMatchObject({ kind: "insurer_silent", party: "insurer", since: d(10) }));

  it("the appraiser's wait covers chase_appraiser", () =>
    expect(item({ appraiser: { linkAt: d(9) }, appraiserTouches: [d(1)], tasks: [task("chase_appraiser", d(2))] })).toEqual({
      state: "waiting", party: "appraiser", since: d(1), returnsAt: d(-3),
    }));

  it("the appraiser's wait covers the report docs the queue handed to the clerk", () => {
    const key = "collect_private_report_docs";
    const over = {
      claimType: "third_party_report", tasks: [task(key, d(2))],
      doToday: [{ ...DO_CALL, escalation: false, task_key: key }],
    } as const;
    const f = { ...over, tasks: [...over.tasks], doToday: [...over.doToday] };
    expect(item({ ...f, appraiser: { linkAt: d(5) } })).toMatchObject({ kind: "appraiser_silent" });
    expect(item({ ...f, appraiser: { linkAt: d(5) }, appraiserTouches: [d(0)] })).toEqual({
      state: "waiting", party: "appraiser", since: d(0), returnsAt: d(-4),
    });
    expect(item(f)).toMatchObject({ kind: "task" });
  });

  it("chase_appraiser with no active link is a task", () =>
    expect(item({ tasks: [task("chase_appraiser", d(2))] })).toMatchObject({ kind: "task" }));

  it("the client's wait covers a client task", () =>
    expect(item({ tasks: [task("chase_missing_docs", d(5))], queueWaits: [wait(d(1), d(-2))] })).toEqual({
      state: "waiting", party: "client", since: d(1), returnsAt: d(-2),
    }));

  it("a client task the queue handed to the clerk is a task", () => {
    const key = "collect_private_report_docs";
    const tasks = [task(key, d(1))];
    const own: DoItem = { ...DO_CALL, escalation: false, task_key: key };
    expect(item({ tasks, doToday: [own] })).toMatchObject({ kind: "task" });
    // Another client rule's wait does not cover it.
    expect(item({ tasks, doToday: [own], queueWaits: [wait(d(1), d(-2))] })).toMatchObject({ kind: "task" });
  });

  it("an in-progress client task is outside the queue, so it is a task", () =>
    expect(item({ tasks: [task("chase_missing_docs", d(1), "in_progress")], queueWaits: [wait(d(1), d(-2))] }))
      .toMatchObject({ kind: "task" }));

  it("a due client task that nothing is holding is a task", () => {
    const tasks = [task("chase_missing_docs", d(1))];
    expect(item({ tasks })).toMatchObject({ kind: "task" });
    expect(item({ tasks, queueWaits: [wait(d(5), d(2))] })).toMatchObject({ kind: "task" });
  });

  it("returns on the earliest date, ignoring blocked, done and covered tasks", () => {
    const tasks = [
      task("follow_up_insurer", d(-1)), task(null, d(-2), "blocked", "א", "b"), task(null, d(-2), "done", "ב", "c"),
      task(null, d(-3), "todo", "ג", "e"), task(null, d(-20), "todo", "ד", "f"),
    ];
    expect(item({ handling: "sent", insurerLastContact: d(1), tasks })).toMatchObject({ state: "waiting", returnsAt: d(-3) });
  });

  it("a blocked overdue task waits on the 14 days", () =>
    expect(item({ tasks: [task(null, d(1), "blocked")] })).toEqual({
      state: "waiting", party: "us", since: d(3), returnsAt: d(-11),
    }));

  it("a touch today restarts the 14 days", () =>
    expect(item({ activityAt: d(30), touches: [d(0)] })).toMatchObject({ state: "waiting", party: "us", returnsAt: d(-14) }));

  it("a client who never submitted is the one we wait for", () =>
    expect(item({ submittedAt: null })).toMatchObject({ state: "waiting", party: "client", since: d(3) }));

  it("no_update does not say nobody owes an answer when someone does", () => {
    const why = "לא היה שום עדכון בתיק, ולכן כדאי לבדוק מה קורה איתו.";
    expect(item({ activityAt: d(20), handling: "sent" })).toMatchObject({ kind: "no_update", why });
    expect(item({ activityAt: d(20), submittedAt: null })).toMatchObject({ kind: "no_update", why });
    expect(item({ activityAt: d(20), submittedAt: null, imported: true })).toMatchObject({
      kind: "no_update", why: "אף אחד לא חייב לנו תשובה, ולכן כדאי לבדוק מה הלאה.",
    });
  });

  it("the latest of several client waits is the last contact, the earliest the return", () =>
    expect(item({ queueWaits: [wait(d(2), d(-2)), wait(d(1), d(-3))] })).toMatchObject({ since: d(1), returnsAt: d(-2) }));
});

describe("workItem: imported claims", () => {
  it("never chase the client", () => {
    const r = item({
      imported: true, handling: "sent", submittedAt: null, insurerLastContact: d(2), send: SEND, doToday: [DO_CALL],
      queueWaits: [wait(d(1), d(-1))],
      tasks: [task("chase_missing_docs", d(5)), task("get_tp_insurer", d(5), "in_progress", "א", "t2"), task("finish_wizard", d(-1), "todo", "ב", "t3")],
    });
    expect(r).toEqual({ state: "waiting", party: "insurer", since: d(2), returnsAt: d(-5) });
  });
  it("never submitted: we are not waiting for a client nobody asked", () =>
    expect(item({ imported: true, submittedAt: null })).toMatchObject({ state: "waiting", party: "us" }));
  it("their other tasks still show", () =>
    expect(item({ imported: true, handling: "legal", tasks: [task("follow_up_insurer", d(1))] })).toMatchObject({ kind: "task" }));
});

describe("workItem: none", () => {
  it.each<Partial<ClaimFacts>>([{ handling: "paid" }, { status: "closed" }, { status: "abandoned" }, { intakePending: true }])(
    "%o", (over) => expect(item({ pendingEmailAt: d(1), readyToSend: true, ...over })).toEqual({ state: "none" }));
});

it("no open claim is ever forgotten", () => {
  const REPORT_DOCS = "collect_private_report_docs";
  const tasks = [
    null,
    ...["follow_up_insurer", "chase_missing_docs", "chase_appraiser", REPORT_DOCS].flatMap((key) =>
      ["todo", "in_progress", "blocked"].map((status) => task(key, d(1), status))),
  ];
  const appraisers = [
    { appraiser: null, appraiserTouches: [] },
    { appraiser: { linkAt: d(9) }, appraiserTouches: [d(1)] }, // running
    { appraiser: { linkAt: d(9) }, appraiserTouches: [d(5)] }, // lapsed
  ];
  // One value on each side of every boundary; more would only repeat the same branches.
  // A contact 7 days old with no nudge is contradictory on purpose.
  const d6 = d(6);
  const contacts = [null, d6, d(7)];
  const ages = [d(13), d(14)];
  const submits = [null, d(2)];
  const handed = [{ ...DO_CALL, escalation: false, task_key: REPORT_DOCS }];

  // Collected and asserted once: an expect per case makes this grid slow.
  const wrong: unknown[] = [];
  for (const claimType of ["own_policy", "third_party_report", "third_party_settlement", "unknown"] as const)
    for (const handling of [null, ...HANDLING_STATUSES])
      for (const submittedAt of submits)
        for (const insurerLastContact of contacts)
          for (const route_approved of claimType === "third_party_settlement" ? [false, true] : [false])
            for (const a of appraisers)
              for (const imported of [false, true])
                for (const t of tasks)
                  for (const activityAt of ages) {
                    const isHanded = t?.key === REPORT_DOCS && t.status === "todo";
                    const over = {
                      claimType, handling, submittedAt, insurerLastContact, activityAt, imported, ...a,
                      checklistState: { route_approved }, tasks: t ? [t] : [], doToday: isHanded ? handed : [],
                    };
                    const r = item(over);
                    // An overdue task is hidden only by a wait that covers it and is still running.
                    const mayHide =
                      !t || t.status === "blocked" ||
                      (t.key === "follow_up_insurer" && insurerLastContact === d6) ||
                      ((t.key === "chase_appraiser" || isHanded) && a === appraisers[1]) ||
                      (imported && (t.key === "chase_missing_docs" || t.key === REPORT_DOCS));
                    const ok =
                      handling === "paid" ? r.state === "none"
                      : r.state === "waiting" ? Date.parse(r.returnsAt) > NOW.getTime() && mayHide
                      : r.state === "act";
                    if (!ok) wrong.push({ over, r });
                  }
  expect(wrong.slice(0, 5)).toEqual([]);
});

describe("sortRows", () => {
  const act = (id: string, kind: "insurer_silent" | "docs_requested", since: string) =>
    ({ id, item: { state: "act", kind, line: "", why: "", party: "us", since } as WorkItem });

  it("by kind, then the longest wait; claims with nothing to do go last", () => {
    const rows = [
      { id: "none", item: { state: "none" } as WorkItem },
      { id: "waiting", item: { state: "waiting", party: "client", since: d(40), returnsAt: d(-1) } as WorkItem },
      act("8", "insurer_silent", d(8)), act("12", "insurer_silent", d(12)), act("docs", "docs_requested", d(1)),
    ];
    const before = [...rows];
    expect(sortRows(rows).map((r) => r.id)).toEqual(["docs", "12", "8", "waiting", "none"]);
    expect(rows).toEqual(before);
  });
});
