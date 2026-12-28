import type { ClaimType } from "@/lib/tasks/types";
import type { HandlingStatus } from "./types";

// What the handler owes next after each handling transition. The engine opens one
// follow-up when the claim is sent and closes it on full payment; in between the
// claim moves through several states that each call for a different action and a
// different date, so every transition replaces that task (same key — the engine
// still closes it on payment). Day counts are field assumptions, like DUE_OFFSETS.
export const FOLLOW_UP_AFTER: Partial<Record<HandlingStatus, { title: string; dueDays: number }>> = {
  sent: { title: "מעקב תשובת המבטחת", dueDays: 14 },
  docs_requested: { title: "לשלוח למבטחת את ההשלמות שביקשה", dueDays: 3 },
  approved_awaiting_payment: { title: "לוודא שהתשלום התקבל", dueDays: 14 },
  partial_paid: { title: "לברר את יתרת התשלום מול המבטחת", dueDays: 7 },
  rejected: { title: "להחליט: ערעור או הליך משפטי", dueDays: 7 },
  appeal: { title: "מעקב תשובה לערעור", dueDays: 14 },
  legal: { title: "מעקב מול עורך הדין", dueDays: 30 },
};

// Third-party claims are chased weekly: an insurer answering a stranger's claim has
// no reason to hurry, and the garage clerk checks in every week (pilot interview,
// 2026-12-20). Overrides FOLLOW_UP_AFTER's day count for this track only.
export const TP_FOLLOW_UP_DAYS: Partial<Record<HandlingStatus, number>> = { sent: 7, appeal: 7 };

/** Days until the follow-up a status calls for, per track. */
export function followUpDays(status: HandlingStatus, claimType: ClaimType): number | null {
  const base = FOLLOW_UP_AFTER[status];
  if (!base) return null;
  return (claimType === "third_party_report" ? TP_FOLLOW_UP_DAYS[status] : undefined) ?? base.dueDays;
}

// Statuses where the next move is the insurer's: an undue follow-up then means
// "waiting", not work. Everywhere else the follow-up is the handler's own task.
export const AWAITING_INSURER: ReadonlySet<HandlingStatus> = new Set([
  "sent",
  "approved_awaiting_payment",
  "appeal",
]);

/** AWAITING_INSURER, except a settlement's approval request once route_approved is ticked. */
export function insurerOwesAnswer(
  status: HandlingStatus | null,
  claimType: ClaimType,
  checklistState: Record<string, boolean> | null,
): boolean {
  if (!status || !AWAITING_INSURER.has(status)) return false;
  // "sent" is the approval request: once the route is approved the next moves are the
  // garage's. A later payment or appeal is the insurer's to answer again.
  return !(status === "sent" && claimType === "third_party_settlement" && checklistState?.route_approved);
}

const STALE_STATUS_MS = 14 * 86_400_000;

/**
 * A follow-up task is due, or 14 days passed with neither a status change nor contact.
 * `contactAts` null = could not be read: silence is then not assumed.
 */
export function handlingOverdue(i: {
  tasks: { key: string | null; status: string; due_at: string | null }[];
  changedAt: string | null;
  contactAts: string[] | null;
  now: Date;
}): boolean {
  const now = i.now.getTime();
  const taskDue = i.tasks.some(
    (t) => t.status !== "done" && t.key?.startsWith("follow_up") && t.due_at && Date.parse(t.due_at) <= now,
  );
  if (taskDue) return true;
  if (!i.changedAt || !i.contactAts) return false;
  const last = Math.max(...[i.changedAt, ...i.contactAts].map((at) => Date.parse(at)));
  return now - last >= STALE_STATUS_MS;
}

// The engine rule that owns the follow-up per track. The settlement track has no
// single post-send follow-up (its chain runs approval → garage → repair), so its
// tasks are left to the engine.
export function followUpKeyFor(claimType: ClaimType): string | null {
  switch (claimType) {
    case "own_policy":
      return "follow_up_insurer";
    case "third_party_report":
      return "follow_up_tp_insurer";
    default:
      return null;
  }
}
