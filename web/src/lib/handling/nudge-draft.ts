// The reminder to a silent insurer, ready to open in the composer: its text and
// where it goes. Pure.
import { EV_ASSISTANT_ACTION, touchesFor } from "@/lib/assistant/actions";
import { addressOf } from "@/lib/email/classify";
import { sendCutoff } from "@/lib/email/compose-files";
import { allowedRecipients, replyRecipient, replySubject } from "@/lib/email/compose-send";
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

/** Null when no reminder is due, or there is no address to send it to. */
export function buildNudgeDraft(i: {
  claimId: string;
  claimType: ClaimType;
  status: HandlingStatus | null;
  closed: boolean;
  checklistState: Record<string, boolean>;
  statusChangedAt: string | null;
  emails: EmailRow[];
  events: NudgeEvent[]; // submission_confirmed, insurer_nudged, assistant_action
  insurerClaimNumber: string | null;
  businessName: string | null;
  now: Date;
}): NudgeDraft | null {
  const { status } = i;
  if (!status || !insurerOwesAnswer(status, i.claimType, i.checklistState)) return null;

  const events = i.events.filter((e) => e.claim_id === i.claimId);
  const confirmed = events
    .filter((e) => e.type === "submission_confirmed")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const confirmedRecipients = confirmed.flatMap((e) => {
    const rec = (e.payload_json as { recipient?: unknown } | null)?.recipient;
    return typeof rec === "string" ? [rec] : [];
  });
  if (allowedRecipients(i.emails, confirmedRecipients).size === 0) return null;

  const state = nudgeState({
    status,
    closed: i.closed,
    emails: i.emails,
    sentAt: sendCutoff(confirmed.map((e) => e.created_at), null),
    nudgedAts: events.filter((e) => e.type === EV_INSURER_NUDGED).map((e) => e.created_at),
    touchedAts: touchesFor(events.filter((e) => e.type === EV_ASSISTANT_ACTION), i.claimId, "insurer"),
    statusChangedAt: i.statusChangedAt,
    now: i.now,
  });
  if (!state) return null;

  // Into the insurer's own thread when it has written (its handler reads that one),
  // else a new email under the claim's subject to the address the claim went to.
  const lastInsurerMail = i.emails
    .filter((e) => e.direction === "inbound" && e.kind !== "business" && !isAutoEmail(e))
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
  const replyTo = lastInsurerMail
    ? {
        emailId: lastInsurerMail.id,
        to: replyRecipient(lastInsurerMail),
        subject: replySubject(lastInsurerMail.subject ?? "", i.claimId),
      }
    : null;

  let recipient: string | null = null;
  if (!replyTo) {
    const lastOutboundTo = i.emails
      .filter((e) => e.direction === "outbound" && e.to_addrs[0] && !e.delivery_failed)
      .sort((a, b) => b.received_at.localeCompare(a.received_at))[0]?.to_addrs[0];
    recipient = addressOf(lastOutboundTo ?? confirmedRecipients[confirmedRecipients.length - 1] ?? "") || null;
    if (!recipient) return null;
  }

  return {
    headline: nudgeHeadline(state),
    body: nudgeBody({ status, state, insurerClaimNumber: i.insurerClaimNumber, businessName: i.businessName }),
    replyTo,
    recipient,
  };
}
