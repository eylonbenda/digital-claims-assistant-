// The clerk answered the insurer from her own mailbox (a reply to our copy, which
// we receive too). Did that reply carry the completions the insurer asked for?
// Pure — spec: docs/superpowers/specs/2026-11-30-business-reply-completions-design.md
import { isHandlingStatus, type HandlingStatus } from "@/lib/handling/types";
import { addressOf } from "./classify";
import { inlineImageNames } from "./display";
import type { EmailRow } from "./load";
import { isBusinessReply } from "./pending";

/**
 * The addresses on the claim known to be the insurer's — narrower than the compose
 * allow-list, which also takes anyone who ever mailed the alias (an appraiser, the
 * client). Counted: the submission's confirmed recipient, and the sender and
 * Reply-To of an inbound message that is from an insurer domain or that the clerk
 * set a handling status from.
 */
export function insurerAddresses(
  emails: Pick<EmailRow, "direction" | "kind" | "from_addr" | "reply_to" | "handled_as">[],
  confirmedRecipients: string[],
): Set<string> {
  const out = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const a = raw ? addressOf(raw).toLowerCase() : "";
    if (a) out.add(a);
  };
  confirmedRecipients.forEach(add);
  for (const e of emails) {
    if (e.direction !== "inbound" || e.kind === "business") continue;
    if (e.kind === "insurer" || (e.handled_as && isHandlingStatus(e.handled_as))) {
      add(e.from_addr);
      add(e.reply_to);
    }
  }
  return out;
}

/** Whether one of the claim's insurer addresses is among the To/Cc. */
export function reachedInsurer(email: Pick<EmailRow, "to_addrs" | "cc_addrs">, allowed: Set<string>): boolean {
  return [...(email.to_addrs ?? []), ...(email.cc_addrs ?? [])].some((r) => allowed.has(addressOf(r).toLowerCase()));
}

export type Recipient = { address: string; insurer: boolean };

/**
 * A reply's To and Cc as the clerk would read them in her mail client: bare
 * lower-cased addresses, each once, the insurer's marked. An address already in To
 * is not repeated in Cc (Outlook's reply-all often doubles the business mailbox).
 */
export function replyRecipients(
  email: Pick<EmailRow, "to_addrs" | "cc_addrs">,
  allowed: Set<string>,
): { to: Recipient[]; cc: Recipient[] } {
  const seen = new Set<string>();
  const list = (raw: string[] | null | undefined): Recipient[] => {
    const out: Recipient[] = [];
    for (const r of raw ?? []) {
      const address = addressOf(r).toLowerCase();
      if (!address || seen.has(address)) continue;
      seen.add(address);
      out.push({ address, insurer: allowed.has(address) });
    }
    return out;
  };
  const to = list(email.to_addrs);
  return { to, cc: list(email.cc_addrs) };
}

/** Attachments that are files, not the signature images the body embeds inline. */
export function realAttachmentCount(email: Pick<EmailRow, "attachments" | "text_body">): number {
  const inline = inlineImageNames(email.text_body);
  return email.attachments.filter((a) => !inline.has(a.filename.toLowerCase())).length;
}

/**
 * A business reply with files, sent to the insurer, while the insurer waits on
 * completions: the completions went out. Anything less leaves the status alone —
 * a false "sent" hides a request that is still open.
 */
export function completionsFromBusinessReply(input: {
  email: EmailRow;
  effective: HandlingStatus | null;
  allowed: Set<string>;
}): boolean {
  const { email } = input;
  return (
    input.effective === "docs_requested" &&
    isBusinessReply(email) &&
    // Files over the inbound budget are not stored, but they were sent.
    (realAttachmentCount(email) > 0 || email.attachments_dropped) &&
    reachedInsurer(email, input.allowed)
  );
}
