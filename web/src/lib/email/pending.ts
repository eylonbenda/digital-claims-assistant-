// Which inbound emails still ask the clerk for a status update, and what she can
// answer. Pure — spec: docs/superpowers/specs/2026-11-22-insurer-email-actions-design.md
import { canTransition } from "@/lib/handling/transitions";
import { HANDLING_STATUSES, type HandlingStatus } from "@/lib/handling/types";
import type { EmailKind, MatchMethod } from "./types";

/** handled_as for an email dismissed without a status change. */
export const HANDLED_NONE = "none";
/** handled_as for an automatic reply, stored handled at ingest — nothing to decide. */
export const HANDLED_AUTO = "auto";
/** handled_as for an inbound email the clerk answered from the claim (no status change). */
export const HANDLED_REPLIED = "replied";

type MailLike = {
  direction: "outbound" | "inbound";
  handled_as?: string | null;
  match_method?: MatchMethod | null;
  kind?: EmailKind;
  subject?: string | null;
};

// "Fwd:", "FW:", "הועבר:" — possibly behind bracketed tags such as our "[OpenTik] "
// or a mail gateway's "[זהירות מייל חיצוני] :".
export function isForwardSubject(subject: string | null | undefined): boolean {
  const s = (subject ?? "").replace(/^(\s*\[[^\]]*\]\s*:?)+/, "").trim();
  return /^(fwd?|fw|הועבר)\s*:/i.test(s);
}

// A message the business wrote itself (its clerk replying to the insurer with us in
// the loop, or answering our copy). It is the business's move, like our own sends:
// nothing to decide, and the wait for the insurer goes on. A forward from the same
// mailbox is different: that carries the insurer's answer (see isPendingEmail).
export function isBusinessReply(email: MailLike): boolean {
  return email.direction === "inbound" && email.kind === "business" && !isForwardSubject(email.subject);
}

// An auto-reply (stored as HANDLED_AUTO), or an insurer auto-ack filed by timing.
// The second covers acks stored before ingest learned to mark them, unless the
// clerk set a status from it: then it is a decided email like any other.
export function isAutoEmail(email: MailLike): boolean {
  if (email.direction !== "inbound") return false;
  if (email.handled_as === HANDLED_AUTO) return true;
  return email.match_method === "auto_ack" && (!email.handled_as || email.handled_as === HANDLED_NONE);
}

export type PendingClaim = { handlingEffective: HandlingStatus | null; closed: boolean };

// Not narrowed by `kind`: a reply the business forwards from its own mailbox is
// still the insurer's answer. Mail that arrived before the claim was sent, or on
// a closed claim, has no status to update.
export function isPendingEmail(
  email: MailLike & { handled_at: string | null },
  claim: PendingClaim,
): boolean {
  return (
    email.direction === "inbound" && !email.handled_at && !isAutoEmail(email) && !isBusinessReply(email) &&
    !!claim.handlingEffective && !claim.closed
  );
}

// Whether a filed message may go back to the inbox. Only inbound mail is ever filed
// by a match that can be wrong; and a message the claim's status was set from stays,
// because it is the record of why the status changed.
export function canUnassign(email: { direction: "outbound" | "inbound"; handled_as: string | null }): boolean {
  return (
    email.direction === "inbound" &&
    (!email.handled_as ||
      email.handled_as === HANDLED_NONE ||
      email.handled_as === HANDLED_AUTO ||
      email.handled_as === HANDLED_REPLIED)
  );
}

// The statuses an insurer's email can move the claim to. "sent" is the business's
// own move (completions went out), never something an inbound email reports.
export function emailTargets(effective: HandlingStatus | null): HandlingStatus[] {
  if (!effective) return [];
  return HANDLING_STATUSES.filter((s) => s !== "sent" && canTransition(effective, s));
}

/** The email body as a starting point for "what did the insurer ask for?". */
export function prefillNote(body: string | null, max = 600): string {
  const text = (body ?? "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}
