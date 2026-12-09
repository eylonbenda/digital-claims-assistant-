import { validRecipient } from "@/lib/submission/confirm";
import { OUTBOUND_MAX_BYTES, overBudget } from "./budget";
import { addressOf } from "./classify";
import { inboundAddress } from "./config";
import { EMAIL_COPY } from "./copy";
import type { EmailRow } from "./load";
import { extractShortIds } from "./match";
import { MAX_BODY_CHARS, SEND_ERROR, fromHeader, type SendPlan } from "./send";

export type ReplySource = Pick<
  EmailRow,
  "id" | "direction" | "kind" | "from_addr" | "reply_to" | "subject" | "message_id" | "references"
>;
export type ClaimEmailMode = { reply: ReplySource } | { new: { recipient: string; subject: string } };
export type ClaimEmailPlan = SendPlan & {
  headers: Record<string, string>;
  messageId: string;
  inReplyTo: string | null;
};

// Addresses already on the claim: what an insurer-side sender used, what we sent to,
// and what the clerk confirmed on submission. Lower-cased bare addresses.
export function allowedRecipients(
  emails: Pick<EmailRow, "direction" | "kind" | "from_addr" | "reply_to" | "to_addrs">[],
  confirmedRecipients: string[],
): Set<string> {
  const out = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const a = raw ? addressOf(raw).toLowerCase() : "";
    if (a) out.add(a);
  };
  for (const e of emails) {
    if (e.direction === "inbound") {
      if (e.kind === "business") continue;
      add(e.from_addr);
      add(e.reply_to);
    } else {
      e.to_addrs.forEach(add);
    }
  }
  confirmedRecipients.forEach(add);
  return out;
}

// Only the reply family counts as "already a reply"; FW:/Fwd:/העבר: still get RE:.
const REPLY_FAMILY = /^\s*(re|aw|השב|תשובה)\s*:/i;

/**
 * The subject of a reply from the claim. Ends with the claim's short id (as
 * buildSubject does) unless it already carries it: an insurer's own subject
 * ("תגובה על פנייתך") has none, and its answer to us is then matched only by
 * thread, which a mail gateway that rebuilds messages can break (weSure, 2026-12-06).
 */
export function replySubject(subject: string, claimId: string): string {
  const s = subject.trim().replace(/^\[OpenTik\]\s+/, "").trim();
  return withClaimId(REPLY_FAMILY.test(s) ? s : `RE: ${s}`, claimId);
}

function withClaimId(subject: string, claimId: string): string {
  const shortId = claimId.slice(0, 8).toLowerCase();
  if (!shortId || extractShortIds(subject).includes(shortId)) return subject;
  return `${subject} — ${shortId}`;
}

export { MAX_BODY_CHARS };
/** References ids kept: the thread root plus the most recent ones. */
export const MAX_REFERENCES = 10;

function cappedReferences(refs: string[]): string[] {
  const ids = refs.map(bracketed);
  return ids.length <= MAX_REFERENCES ? ids : [ids[0], ...ids.slice(-(MAX_REFERENCES - 1))];
}

// Wrap a Message-ID in <…> unless it already is.
function bracketed(id: string): string {
  const t = id.trim();
  return t.startsWith("<") && t.endsWith(">") ? t : `<${t}>`;
}

export function replyRecipient(src: ReplySource): string {
  return addressOf(src.reply_to ?? src.from_addr).toLowerCase();
}

export function planClaimEmail(input: {
  claimId: string;
  business: { name: string | null; claimsMailbox: string | null; inboundAlias: string | null };
  inboundDomain: string;
  mode: ClaimEmailMode;
  allowed: Set<string>;
  body: string;
  sizes: number[];
  newId: () => string;
}): { error: string } | ClaimEmailPlan {
  const { business, mode } = input;
  if (!business.inboundAlias) return { error: SEND_ERROR.notEnabled };

  const reply = "reply" in mode ? mode.reply : null;
  const fresh = "new" in mode ? mode.new : null;
  const to = validRecipient(reply ? replyRecipient(reply) : (fresh?.recipient ?? ""))?.toLowerCase();
  if (!to) return { error: SEND_ERROR.invalidRecipient };
  if (!input.allowed.has(to)) return { error: EMAIL_COPY.recipientNotOnClaim };

  const domain = input.inboundDomain.toLowerCase();
  const mailbox = business.claimsMailbox ? addressOf(business.claimsMailbox) : "";
  if (to.endsWith(`@${domain}`) || (mailbox && to === mailbox)) {
    return { error: SEND_ERROR.notInsurer };
  }

  if (!input.body.trim()) return { error: EMAIL_COPY.emptyBody };
  if (input.body.length > MAX_BODY_CHARS) return { error: EMAIL_COPY.bodyTooLong };
  if (overBudget(input.sizes, OUTBOUND_MAX_BYTES)) return { error: SEND_ERROR.tooLarge };

  const address = inboundAddress(business.inboundAlias, domain);
  const messageId = `<${input.newId()}@${domain}>`;
  const headers: Record<string, string> = { "Message-ID": messageId };
  let inReplyTo: string | null = null;
  if (reply?.message_id) {
    inReplyTo = bracketed(reply.message_id);
    headers["In-Reply-To"] = inReplyTo;
    headers["References"] = [...cappedReferences(reply.references ?? []), inReplyTo].join(" ");
  }

  return {
    from: fromHeader(business.name, address),
    replyTo: address,
    to,
    cc: mailbox ? [mailbox] : [],
    subject: reply ? replySubject(reply.subject, input.claimId) : (fresh?.subject ?? ""),
    text: input.body,
    headers,
    messageId,
    inReplyTo,
  };
}
