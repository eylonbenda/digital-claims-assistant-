// The reminder to a silent insurer, ready to open in the composer: its text and
// where it goes. Pure.
import { EV_ASSISTANT_ACTION, touchesFor } from "@/lib/assistant/actions";
import { claimRecipients } from "@/lib/email/claim-recipients";
import { sendCutoff } from "@/lib/email/compose-files";
import { replyRecipient, replySubject } from "@/lib/email/compose-send";
import type { EmailRow } from "@/lib/email/load";
import { isAutoEmail } from "@/lib/email/pending";
import type { ClaimType } from "@/lib/tasks/types";
import { insurerOwesAnswer } from "./followup";
import { EV_INSURER_NUDGED, nudgeBody, nudgeHeadline, nudgeState } from "./nudge";
import type { HandlingStatus } from "./types";

export type NudgeDraft = {
  headline: string;
  body: string;
  replyTo: { emailId: string; to: string; subject: string } | null;
  recipient: string | null; // for a new email; null when replyTo is set
};

export type NudgeEvent = { claim_id: string; type: string; created_at: string; payload_json: unknown };

/** Null when no reminder is due, there is no address to send it to, or a read failed. */
export function buildNudgeDraft(i: {
  claimId: string;
  claimType: ClaimType;
  status: HandlingStatus | null;
  closed: boolean;
  checklistState: Record<string, boolean>;
  statusChangedAt: string | null;
  // Null = the read failed: a reminder or a call may be missing, so none is offered.
  emails: EmailRow[] | null;
  events: NudgeEvent[] | null; // submission_confirmed, insurer_nudged, assistant_action
  insurerClaimNumber: string | null;
  businessName: string | null;
  now: Date;
}): NudgeDraft | null {
  const { status, emails } = i;
  if (!emails || !i.events) return null;
  if (!status || !insurerOwesAnswer(status, i.claimType, i.checklistState)) return null;

  const events = i.events.filter((e) => e.claim_id === i.claimId);
  const confirmedAts = events.filter((e) => e.type === "submission_confirmed").map((e) => e.created_at);
  const addresses = claimRecipients(emails, events);

  const state = nudgeState({
    status,
    closed: i.closed,
    emails,
    sentAt: sendCutoff(confirmedAts, null),
    nudgedAts: events.filter((e) => e.type === EV_INSURER_NUDGED).map((e) => e.created_at),
    touchedAts: touchesFor(events.filter((e) => e.type === EV_ASSISTANT_ACTION), i.claimId, "insurer"),
    statusChangedAt: i.statusChangedAt,
    now: i.now,
  });
  if (!state) return null;

  // Into the insurer's own thread when it has written (its handler reads that one),
  // else a new email under the claim's subject to the address the claim went to.
  const lastInsurerMail = emails
    .filter((e) => e.direction === "inbound" && e.kind !== "business" && !isAutoEmail(e))
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
  const replyTo = lastInsurerMail
    ? {
        emailId: lastInsurerMail.id,
        to: replyRecipient(lastInsurerMail),
        subject: replySubject(lastInsurerMail.subject ?? "", i.claimId),
      }
    : null;

  // With no default address, the first one on the claim, as the compose form preselects.
  const recipient = replyTo ? null : (addresses.defaultRecipient ?? addresses.allowed[0] ?? null);
  if (!replyTo && !recipient) return null;

  return {
    headline: nudgeHeadline(state),
    body: nudgeBody({ status, state, insurerClaimNumber: i.insurerClaimNumber, businessName: i.businessName }),
    replyTo,
    recipient,
  };
}
