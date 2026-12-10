// Shapes shared by the email module (spec: docs/superpowers/specs/2026-11-15-email-relay-phase1-design.md).

// Who a stored message is from: the business's own claims mailbox, an insurer
// (sender domain in the directory), or anyone else.
export type EmailKind = "business" | "insurer" | "other";
// How a message got onto its claim. "auto_ack" is the one guess among them: see matchAck().
// "insurer_number": the subject carries an insurer claim/policy number stored on one claim (migration 022).
// "plate_insurer": the insurer's first message, by its sender domain + a plate on one open claim (migration 024).
export type MatchMethod = "subject_id" | "thread" | "auto_ack" | "insurer_number" | "plate_insurer" | "manual";

export type InboundAttachment = {
  filename: string;
  mime: string | null;
  size: number;
  download: () => Promise<Uint8Array>;
};

// One inbound message as the provider adapter hands it over. `text` is the plain
// text part or null — HTML is never read.
export type InboundEmail = {
  providerId: string;
  messageId: string | null;
  inReplyTo: string | null;
  // The raw Reply-To header (not parsed here: ingest keeps it only when it is one address).
  replyTo: string | null;
  references: string[];
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string | null;
  headers: Record<string, string>;
  attachments: InboundAttachment[];
};
