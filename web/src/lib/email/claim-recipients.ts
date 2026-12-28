// Who the claim's insurer mail can go to, and the address offered first. Pure; one
// rule for the claim page's compose form and the reminder draft.
import { addressOf } from "./classify";
import { allowedRecipients } from "./compose-send";

export function claimRecipients(
  emails: (Parameters<typeof allowedRecipients>[0][number] & { received_at: string; delivery_failed: boolean })[],
  events: { type: string; created_at: unknown; payload_json: unknown }[],
): { confirmed: string[]; allowed: string[]; defaultRecipient: string | null } {
  // Recipients the clerk confirmed on submission, oldest first.
  const confirmed = events
    .filter((e) => e.type === "submission_confirmed")
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .flatMap((e) => {
      const rec = (e.payload_json as { recipient?: unknown } | null)?.recipient;
      return typeof rec === "string" ? [rec] : [];
    });
  const lastOutboundTo = emails
    .filter((e) => e.direction === "outbound" && e.to_addrs[0] && !e.delivery_failed)
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0]?.to_addrs[0];
  return {
    confirmed,
    allowed: [...allowedRecipients(emails, confirmed)],
    defaultRecipient: addressOf(lastOutboundTo ?? confirmed[confirmed.length - 1] ?? "") || null,
  };
}
