// Whose move is it on a claim, and why. Pure: facts and `now` in, one answer out.
// Every open claim is either a row for the clerk or waiting with a future return
// date, so none is ever forgotten (spec 2026-12-25-clerk-assistant, Invariant).
import { claimStage } from "@/lib/dashboard/stage";
import { insurerOwesAnswer } from "@/lib/handling/followup";
import { NUDGE_AFTER_DAYS, type NudgeState } from "@/lib/handling/nudge";
import type { HandlingStatus } from "@/lib/handling/types";
import type { DoItem, QueueWait, SendItem } from "@/lib/outbound/queue";
import { SEND_RULES } from "@/lib/outbound/rules";
import type { ClaimType } from "@/lib/tasks/types";
import { KIND_ORDER, PARTY_OF, type ActionKind, type Party, type WorkKind } from "./actions";
import { ROW_COPY, type RowCopy } from "./copy";

// Our assumptions, to be tuned with the garage. The insurer's days are
// NUDGE_AFTER_DAYS; each client rule carries its own cooldownDays.
export const APPRAISER_WAIT_DAYS = 4;
export const NO_UPDATE_DAYS = 14;

const DAY_MS = 86_400_000;

export type ClaimFacts = {
  status: string;
  intakePending: boolean;
  imported: boolean;
  claimType: ClaimType;
  checklistState: Record<string, boolean>;
  handling: HandlingStatus | null;
  handlingChangedAt: string | null;
  createdAt: string;
  submittedAt: string | null;
  activityAt: string;
  readyToSend: boolean;
  docsRequestNote: string | null;
  /** The oldest email waiting for her (isPendingEmail). */
  pendingEmailAt: string | null;
  insurerNudge: NudgeState | null;
  insurerLastContact: string | null;
  // This claim's items only.
  send: SendItem | null;
  doToday: DoItem[];
  queueWaits: QueueWait[];
  /** An active appraiser link and no active appraiser_report. */
  appraiser: { linkAt: string } | null;
  appraiserTouches: string[];
  /** Touches of every party. */
  touches: string[];
  tasks: { id: string; key: string | null; title: string; status: string; due_at: string | null }[];
};

export type WorkItem =
  | { state: "act"; kind: WorkKind; line: string; why: string; party: Party; since: string }
  | { state: "waiting"; party: Party; since: string; returnsAt: string }
  | { state: "none" };

type Task = ClaimFacts["tasks"][number];

const INSURER_TASKS = new Set(["follow_up_insurer", "follow_up_tp_insurer", "follow_up_approval"]);
const APPRAISER_TASK = "chase_appraiser";
// On third_party_report the appraiser's report is chased by this client rule, which the
// queue hands to the clerk when nothing is left to ask the client for.
const REPORT_DOCS_TASK = "collect_private_report_docs";

const latest = (first: string, ...rest: string[]) =>
  rest.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), first);
const addDays = (at: string, days: number) => Date.parse(at) + days * DAY_MS;
const isClientTask = (key: string | null) => key !== null && Object.hasOwn(SEND_RULES, key);

export function workItem(facts: ClaimFacts, now: Date): WorkItem {
  const stage = claimStage({
    status: facts.status, submitted_at: facts.submittedAt, handling_effective: facts.handling,
  });
  if (stage === "closed" || facts.intakePending) return { state: "none" };

  // A claim added after it was sent: its client was never asked through the app.
  const f: ClaimFacts = facts.imported
    ? {
        ...facts,
        send: null,
        doToday: facts.doToday.filter((i) => !isClientTask(i.task_key)),
        queueWaits: [],
        tasks: facts.tasks.filter((t) => !isClientTask(t.key)),
      }
    : facts;

  const nowMs = now.getTime();
  const owed = insurerOwesAnswer(f.handling, f.claimType, f.checklistState);
  const appraiserAt = f.appraiser && latest(f.appraiser.linkAt, ...f.appraiserTouches);

  // When each party's wait ends; null when there is none to count.
  const insurerEnds = owed && f.insurerLastContact ? addDays(f.insurerLastContact, NUDGE_AFTER_DAYS) : null;
  const appraiserEnds = appraiserAt ? addDays(appraiserAt, APPRAISER_WAIT_DAYS) : null;
  const clientEnds = f.queueWaits.map((w) => Date.parse(w.returns_at));
  const running = (end: number | null): end is number => end !== null && end > nowMs;

  // A task never brings back a claim that is inside a wait. Only a wait still
  // running covers it: once lapsed, hiding the task would hide the claim.
  const handedToClerk = new Set(f.doToday.filter((i) => !i.escalation).map((i) => i.task_key));
  const chasesAppraiser = (key: string) =>
    key === APPRAISER_TASK || (key === REPORT_DOCS_TASK && handedToClerk.has(key));
  const coveredByOther = (t: Task) =>
    t.key !== null &&
    ((INSURER_TASKS.has(t.key) && running(insurerEnds)) || (chasesAppraiser(t.key) && running(appraiserEnds)));
  // The queue looks only at "todo" tasks, so it holds back no other.
  const coveredByClient = (t: Task) =>
    isClientTask(t.key) && t.status === "todo" && !handedToClerk.has(t.key) && clientEnds.some(running);

  const dated = f.tasks.flatMap((t) =>
    t.due_at && t.status !== "done" && t.status !== "blocked" && !coveredByOther(t) ? [{ ...t, due_at: t.due_at }] : [],
  );
  const dueTask = dated
    .filter((t) => Date.parse(t.due_at) <= nowMs && !coveredByClient(t))
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))[0];

  const row = (kind: WorkKind, copy: RowCopy, since: string): WorkItem => ({
    state: "act", kind, ...copy, party: Object.hasOwn(PARTY_OF, kind) ? PARTY_OF[kind as ActionKind] : "us", since,
  });
  const taskDue = (id: string) => f.tasks.find((t) => t.id === id)?.due_at;

  const tryKind = (kind: WorkKind): WorkItem | null => {
    switch (kind) {
      case "insurer_email":
        return f.pendingEmailAt ? row(kind, ROW_COPY[kind](f.pendingEmailAt, now), f.pendingEmailAt) : null;
      case "docs_requested":
        return f.handling === kind
          ? row(kind, ROW_COPY[kind](f.docsRequestNote), f.handlingChangedAt ?? f.activityAt) : null;
      case "rejected":
        return f.handling === kind ? row(kind, ROW_COPY[kind](), f.handlingChangedAt ?? f.activityAt) : null;
      case "ready_to_send":
        return f.readyToSend ? row(kind, ROW_COPY[kind](), f.activityAt) : null;
      case "classify":
        return f.submittedAt && f.claimType === "unknown" && !f.handling
          ? row(kind, ROW_COPY[kind](), f.submittedAt) : null;
      case "insurer_silent":
        return owed && f.insurerNudge
          ? row(kind, ROW_COPY[kind](f.insurerNudge), f.insurerLastContact ?? f.activityAt) : null;
      case "client_call": {
        const call = f.doToday.filter((i) => i.escalation).sort((a, b) => b.overdue_days - a.overdue_days)[0];
        return call ? row(kind, ROW_COPY[kind](), taskDue(call.task_id) ?? f.activityAt) : null;
      }
      case "client_silent":
        return f.send
          ? row(kind, ROW_COPY[kind](f.send, now), f.send.last_sent_at ?? taskDue(f.send.task_id) ?? f.activityAt)
          : null;
      case "appraiser_silent":
        return f.appraiser && appraiserAt && !running(appraiserEnds)
          ? row(kind, ROW_COPY[kind](f.appraiser.linkAt), appraiserAt) : null;
      case "task":
        return dueTask ? row(kind, ROW_COPY[kind](dueTask.title, dueTask.due_at), dueTask.due_at) : null;
      case "no_update":
        return null; // Only once nothing is left to wait for, below.
    }
  };
  for (const kind of KIND_ORDER) {
    const found = tryKind(kind);
    if (found) return found;
  }

  const waitFor = waitingFor(f, owed, appraiserAt);
  const waiting = (returnsAt: number): WorkItem => ({
    state: "waiting", ...waitFor, returnsAt: new Date(returnsAt).toISOString(),
  });
  const returns = [insurerEnds, appraiserEnds, ...clientEnds, ...dated.map((t) => Date.parse(t.due_at))].filter(running);
  if (returns.length > 0) return waiting(Math.min(...returns));

  const base = latest(f.activityAt, ...f.touches);
  const quietEnds = addDays(base, NO_UPDATE_DAYS);
  if (running(quietEnds)) return waiting(quietEnds);
  const quietDays = Math.floor((nowMs - Date.parse(base)) / DAY_MS);
  return row("no_update", ROW_COPY.no_update(quietDays, waitFor.party !== "us"), base);
}

// Who owes the next answer, and when they were last in contact.
function waitingFor(f: ClaimFacts, owed: boolean, appraiserAt: string | null): { party: Party; since: string } {
  if (owed) return { party: "insurer", since: f.insurerLastContact ?? f.activityAt };
  const [first, ...rest] = f.queueWaits.map((w) => w.since);
  if (first) return { party: "client", since: latest(first, ...rest) };
  // An imported claim's client was never asked for anything.
  if (!f.submittedAt && !f.handling && !f.imported) return { party: "client", since: f.activityAt };
  if (appraiserAt) return { party: "appraiser", since: appraiserAt };
  return { party: "us", since: f.activityAt };
}

/** The panel's order: by kind, then the longest wait. Claims with nothing to do go last. */
export function sortRows<T extends { item: WorkItem }>(rows: T[]): T[] {
  const rank = ({ item }: T) =>
    item.state === "act" ? KIND_ORDER.indexOf(item.kind) : KIND_ORDER.length + (item.state === "waiting" ? 0 : 1);
  const since = ({ item }: T) => (item.state === "none" ? 0 : Date.parse(item.since));
  return [...rows].sort((a, b) => rank(a) - rank(b) || since(a) - since(b));
}
