// The clerk's work kinds, and the "touches" she records: moments she dealt with a party
// outside the system (a phone call, say), which restart that party's wait.

export const EV_ASSISTANT_ACTION = "assistant_action";

export type WorkKind = "insurer_email" | "docs_requested" | "rejected" | "ready_to_send" | "classify"
  | "insurer_silent" | "client_call" | "client_silent" | "appraiser_silent" | "task" | "no_update";

/** Highest priority first. */
export const KIND_ORDER: readonly WorkKind[] = [
  "insurer_email", "docs_requested", "rejected", "ready_to_send", "classify",
  "insurer_silent", "client_call", "client_silent", "appraiser_silent", "task", "no_update",
];

export type Party = "client" | "insurer" | "appraiser" | "us";

/** Only these kinds can be cleared by hand; the rest clear when the claim itself changes. */
export type ActionKind = "insurer_silent" | "client_call" | "client_silent" | "appraiser_silent" | "no_update";

export const PARTY_OF: Record<ActionKind, Party> = {
  insurer_silent: "insurer",
  client_call: "client",
  client_silent: "client",
  appraiser_silent: "appraiser",
  no_update: "us",
};

export type ActionHow = "sent" | "handled";

const fields = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};

export function parseAction(body: unknown): { kind: ActionKind; how: ActionHow } | null {
  const { kind, how } = fields(body);
  if (typeof kind !== "string" || !Object.hasOwn(PARTY_OF, kind)) return null;
  if (how !== "sent" && how !== "handled") return null;
  return { kind: kind as ActionKind, how };
}

export type ActionEvent = { claim_id: string; created_at: string; payload_json: unknown };

/** ISO times that restart the party's wait. "handled" always; "sent" only for the appraiser. */
export function touchesFor(events: ActionEvent[], claimId: string, party: Party): string[] {
  return events
    .filter((e) => {
      if (e.claim_id !== claimId) return false;
      const p = fields(e.payload_json);
      // A message sent to the client or insurer is already tracked where it is sent; the appraiser's is not.
      return p.party === party && (p.how === "handled" || (p.how === "sent" && party === "appraiser"));
    })
    .map((e) => e.created_at);
}
