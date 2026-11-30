// The clerk answered the insurer from her own mailbox (a reply to our copy, which
// we receive too). Did that reply carry the completions the insurer asked for?
// Pure — spec: docs/superpowers/specs/2026-11-30-business-reply-completions-design.md
import type { HandlingStatus } from "@/lib/handling/types";
import { addressOf } from "./classify";
import { inlineImageNames } from "./display";
import type { EmailRow } from "./load";
import { isBusinessReply } from "./pending";

/** Whether one of the claim's insurer addresses is among the To/Cc. */
export function reachedInsurer(email: Pick<EmailRow, "to_addrs" | "cc_addrs">, allowed: Set<string>): boolean {
  return [...(email.to_addrs ?? []), ...(email.cc_addrs ?? [])].some((r) => allowed.has(addressOf(r).toLowerCase()));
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
    realAttachmentCount(email) > 0 &&
    reachedInsurer(email, input.allowed)
  );
}
