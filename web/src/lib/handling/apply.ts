import type { ClaimType, ClaimStatus } from "@/lib/tasks/types";
import { canTransition, requirementFor, sentMilestoneFor } from "./transitions";
import { effectiveHandling } from "./effective";
import { isHandlingStatus, type HandlingStatus } from "./types";
import { REQUIREMENT_ERROR } from "./copy";
import { FOLLOW_UP_AFTER, followUpDays, followUpKeyFor } from "./followup";
import { INSURER_DIRECTORY } from "@/lib/submission/directory";

// Where "send to another insurer" is offered: the claim reached an insurer that
// turned out to be the wrong one ("הלקוח לא מבוטח אצלנו"). Past these the claim is
// in a real dispute (appeal, legal) or paid — redirecting it would erase that.
export const REDIRECT_FROM: ReadonlySet<HandlingStatus> = new Set(["sent", "docs_requested", "rejected"]);

export type Lawyer = { name: string; phone?: string; email?: string };

export const CLOSURE_REASONS = [
  "paid_closed",
  "rejected_final",
  "for_information",
  "other",
] as const;
export type ClosureReason = (typeof CLOSURE_REASONS)[number];

export type HandlingInput = {
  to?: HandlingStatus;
  close?: { reason: ClosureReason; note?: string };
  // Correction path: undo a mistaken "sent" (only while still at sent).
  revert?: boolean;
  // Wrong insurer: back to "not sent" with the claim's insurer swapped, so the
  // send panel reopens addressed to the right one. Value = INSURER_DIRECTORY key.
  redirect?: { insurer: string };
  note?: string;
  lawyer?: Lawyer;
  // Set when the clerk applied an AI email proposal: whether she changed it first.
  proposal?: { emailId: string; edited: boolean };
  current: {
    handling_status: string | null;
    checklist_state: Record<string, boolean> | null;
    claim_type: ClaimType;
    status: ClaimStatus | string;
    policy_insurer?: string | null;
    at_fault_insurer?: string | null;
  };
  docs: { type: string }[];
  now: Date;
};

export type HandlingPlan = {
  update: Record<string, string | null>;
  summaryPatch?: Record<string, unknown>;
  event: { type: string; payload: Record<string, unknown> };
  milestoneTick?: string;
  milestoneUntick?: string;
  // Revert only: the confirm's follow_up_* task is now moot — close it.
  completeFollowUps?: boolean;
  // Replace the open follow-up task with the one this status calls for.
  followUp?: { key: string; title: string; due_at: string };
  // Manual close: the claim's remaining template tasks are moot.
  completeTemplateTasks?: boolean;
};

// Pure planner behind PATCH /api/claims/[id]/handling. The route is I/O glue.
export function planHandlingUpdate(input: HandlingInput): { error: string } | HandlingPlan {
  const { current, now } = input;

  if (input.close) {
    if (!CLOSURE_REASONS.includes(input.close.reason)) {
      return { error: "סיבת סגירה לא מוכרת" };
    }
    const closure = { reason: input.close.reason, ...(input.close.note ? { note: input.close.note } : {}) };
    return {
      update: { status: "closed", closed_at: now.toISOString() },
      summaryPatch: { handling: { closure } },
      event: { type: "claim_closed", payload: closure },
      completeTemplateTasks: true,
    };
  }

  const from = effectiveHandling(current.handling_status, current.checklist_state, current.claim_type);

  if (input.revert) {
    if (from !== "sent") return { error: "ניתן לבטל שליחה רק כל עוד הסטטוס הוא נשלחה" };
    const milestone = sentMilestoneFor(current.claim_type);
    return {
      update: { handling_status: null, handling_status_changed_at: now.toISOString() },
      event: { type: "handling_reverted", payload: { from: "sent" } },
      ...(milestone ? { milestoneUntick: milestone } : {}),
      completeFollowUps: true,
    };
  }

  if (input.redirect) {
    if (!from || !REDIRECT_FROM.has(from)) {
      return { error: "שליחה למבטחת אחרת אפשרית רק אחרי שליחה, לפני ערעור או תשלום" };
    }
    const insurer = input.redirect.insurer;
    if (!Object.hasOwn(INSURER_DIRECTORY, insurer)) return { error: "מבטחת לא מוכרת" };
    // Own-policy claims go to the client's insurer; both third-party tracks to the at-fault one.
    const column = current.claim_type === "own_policy" ? "policy_insurer" : "at_fault_insurer";
    const previous = current[column] ?? null;
    if (previous === insurer) return { error: "זו כבר המבטחת של התיק — בחרו מבטחת אחרת" };
    const milestone = sentMilestoneFor(current.claim_type);
    const note = input.note?.trim();
    return {
      update: { handling_status: null, handling_status_changed_at: now.toISOString(), [column]: insurer },
      event: {
        type: "insurer_redirected",
        payload: { from, from_insurer: previous, to_insurer: insurer, ...(note ? { note } : {}) },
      },
      ...(milestone ? { milestoneUntick: milestone } : {}),
      completeFollowUps: true,
    };
  }

  if (!isHandlingStatus(input.to)) return { error: "סטטוס יעד לא מוכר" };
  const to = input.to;
  // "sent" is only ever set by the confirm route (which also ticks the
  // milestone + logs the submission event); setting it here would wedge the claim.
  if (to === "sent" && from === null) {
    return { error: "סימון כנשלחה נעשה דרך מסך השליחה" };
  }
  if (!canTransition(from, to)) {
    return { error: `מעבר לא חוקי: ${from ?? "טרם נשלחה"} → ${to}` };
  }

  const req = requirementFor(to);
  if (req.evidenceDoc && !input.docs.some((d) => d.type === req.evidenceDoc)) {
    return { error: REQUIREMENT_ERROR[to] ?? "חסר מסמך מגבה" };
  }
  const note = input.note?.trim();
  if (req.note && !note) return { error: REQUIREMENT_ERROR[to] ?? "חסרה הודעה" };
  if (req.lawyer && !(input.lawyer?.name?.trim() && (input.lawyer.phone?.trim() || input.lawyer.email?.trim()))) {
    return { error: REQUIREMENT_ERROR[to] ?? "חסרים פרטי עורך דין" };
  }

  const plan: HandlingPlan = {
    update: {
      handling_status: to,
      handling_status_changed_at: now.toISOString(),
    },
    event: {
      type: "handling_changed",
      payload: {
        from,
        to,
        ...(note ? { note } : {}),
        ...(input.proposal ? { proposal: { email_id: input.proposal.emailId, edited: input.proposal.edited } } : {}),
      },
    },
  };
  // What the insurer asked for must stay in front of the handler until it is answered —
  // the event log alone is never rendered. Kept until the next request replaces it.
  if (to === "docs_requested" && note) {
    plan.summaryPatch = { handling: { docs_request: { note, at: now.toISOString() } } };
  }
  if (req.lawyer && input.lawyer) {
    const lawyer: Lawyer = { name: input.lawyer.name.trim() };
    if (input.lawyer.phone?.trim()) lawyer.phone = input.lawyer.phone.trim();
    if (input.lawyer.email?.trim()) lawyer.email = input.lawyer.email.trim();
    plan.summaryPatch = { handling: { lawyer } };
  }
  // Only a FULL payment ticks payment_received — the engine closes the claim
  // on that milestone, and a partially-paid claim must stay open (spec ruling).
  if (to === "paid") plan.milestoneTick = "payment_received";
  const next = FOLLOW_UP_AFTER[to];
  const followUpKey = followUpKeyFor(current.claim_type);
  if (next && followUpKey) {
    plan.followUp = {
      key: followUpKey,
      title: next.title,
      due_at: new Date(now.getTime() + (followUpDays(to, current.claim_type) ?? next.dueDays) * 86_400_000).toISOString(),
    };
  }
  return plan;
}
