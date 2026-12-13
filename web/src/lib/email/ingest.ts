import { INBOUND_MAX_BYTES, overBudget, storageName } from "./budget";
import { addressOf, classifyKind, isAutoReply, isOwnMail, parseAlias, singleReplyTo } from "./classify";
import { ACK_WINDOW_MS, matchAck, matchClaim, type RecentEmail } from "./match";
import { normalizeRef, statedRef, type InsurerRef } from "./insurer-ref";
import { claimByPlateAndInsurer, domainOf, type PlateClaim } from "./plate-match";
import { HANDLED_AUTO } from "./pending";
import type { EmailKind, InboundEmail, MatchMethod } from "./types";

export type EmailRow = {
  id: string;
  agent_id: string;
  claim_id: string | null;
  direction: "inbound";
  kind: EmailKind;
  provider_id: string;
  message_id: string | null;
  in_reply_to: string | null;
  from_addr: string;
  to_addrs: string[];
  cc_addrs: string[];
  subject: string;
  text_body: string | null;
  match_method: MatchMethod | null;
  attachments_dropped: boolean;
  // Migration 018: where a reply should go (one bare address) and the thread's Message-IDs.
  reply_to: string | null;
  references: string[] | null;
  // Set only for an automatic reply: stored already handled (migration 015 columns).
  handled_at?: string;
  handled_as?: string;
};

export type AttachmentRow = {
  email_id: string;
  filename: string;
  mime: string | null;
  size_bytes: number;
  storage_path: string;
};

// What ingest needs from the database and storage. The Supabase implementation is
// in store.ts; tests pass an in-memory one.
export type EmailStore = {
  hasProviderId(providerId: string): Promise<boolean>;
  agentByAlias(alias: string): Promise<{ id: string; claims_mailbox: string | null } | null>;
  claimIds(agentId: string): Promise<string[]>;
  // Insurer claim/policy numbers stored on the business's claims (migration 022);
  // empty, not an error, before the migration is applied.
  insurerRefs(agentId: string): Promise<InsurerRef[]>;
  // Message-ID of each stored message already on a claim → that claim.
  threadIndex(agentId: string): Promise<Map<string, string>>;
  // The business's open claims with their plates and insurer domains, for the plate +
  // insurer match (claimByPlateAndInsurer). Read only when nothing else matched.
  // ownDomains: the business's and our own mail domains, never an insurer's.
  plateClaims(agentId: string, ownDomains: string[]): Promise<PlateClaim[]>;
  // Stores the insurer claim number an insurer's mail states, on a claim that has none
  // yet. False when the claim already has one, or before migration 022.
  saveStatedClaimNumber(claimId: string, value: string, emailId: string): Promise<boolean>;
  // The business's stored messages, sent and received, since the given ISO time.
  recentEmails(agentId: string, since: string): Promise<RecentEmail[]>;
  upload(path: string, bytes: Uint8Array, mime: string | null): Promise<void>;
  insertEmail(row: EmailRow): Promise<void>;
  insertAttachments(rows: AttachmentRow[]): Promise<void>;
};

export type IngestResult =
  | { outcome: "own_mail" | "duplicate" | "unknown_alias" }
  | {
      outcome: "stored";
      emailId: string;
      agentId: string;
      claimId: string | null;
      kind: EmailKind;
      // What the copy to the business needs: who it goes to, the address it is sent
      // from, and the files as they were stored (empty when they were dropped).
      alias: string;
      claimsMailbox: string | null;
      files: { filename: string; content: Uint8Array }[];
    };

// Stores one inbound message and files it on a claim when it can. Anything it
// throws is a failure the caller answers with a non-200, so the provider retries:
// a message is either stored or will be tried again, never silently dropped.
export async function ingestInbound(
  email: InboundEmail,
  store: EmailStore,
  opts: { inboundDomain: string; insurerDomains: string[]; newId?: () => string; now?: () => Date },
): Promise<IngestResult> {
  // Our own copy coming back (see isOwnMail). Not stored, not copied again.
  if (isOwnMail(email, opts.inboundDomain)) return { outcome: "own_mail" };
  if (await store.hasProviderId(email.providerId)) return { outcome: "duplicate" };

  const alias = parseAlias([...email.to, ...email.cc], opts.inboundDomain);
  const agent = alias ? await store.agentByAlias(alias) : null;
  if (!agent) return { outcome: "unknown_alias" };

  const [claimIds, claimByMessageId, insurerRefs] = await Promise.all([
    store.claimIds(agent.id),
    store.threadIndex(agent.id),
    store.insurerRefs(agent.id),
  ]);
  const sender = addressOf(email.from);
  let match: { claimId: string; method: MatchMethod } | null = matchClaim(email, { claimIds, claimByMessageId, insurerRefs });
  if (!match && sender) {
    const ownDomains = [opts.inboundDomain, domainOf(agent.claims_mailbox ?? "")].filter(Boolean);
    const claimId = claimByPlateAndInsurer(sender, [email.subject, email.text], await store.plateClaims(agent.id, ownDomains));
    if (claimId) match = { claimId, method: "plate_insurer" };
  }
  if (!match && sender) {
    const since = new Date((opts.now?.() ?? new Date()).getTime() - ACK_WINDOW_MS).toISOString();
    const claimId = matchAck(sender, await store.recentEmails(agent.id, since));
    if (claimId) match = { claimId, method: "auto_ack" };
  }
  const kind = classifyKind(email.from, agent.claims_mailbox, opts.insurerDomains);

  const emailId = (opts.newId ?? (() => crypto.randomUUID()))();
  const dropped = overBudget(email.attachments.map((a) => a.size), INBOUND_MAX_BYTES);

  // Files first, row second: the row is what the duplicate check sees, so it must
  // not exist until the files do. A failure here leaves at most orphan files, and
  // the retry stores the message whole.
  const attachments: AttachmentRow[] = [];
  const files: { filename: string; content: Uint8Array }[] = [];
  if (!dropped) {
    for (const [i, a] of email.attachments.entries()) {
      const path = `emails/${agent.id}/${emailId}/${storageName(i, a.filename)}`;
      const content = await a.download();
      await store.upload(path, content, a.mime);
      files.push({ filename: a.filename || "file", content });
      attachments.push({
        email_id: emailId, filename: a.filename || "file", mime: a.mime, size_bytes: a.size, storage_path: path,
      });
    }
  }

  await store.insertEmail({
    id: emailId,
    agent_id: agent.id,
    claim_id: match?.claimId ?? null,
    direction: "inbound",
    kind,
    provider_id: email.providerId,
    message_id: email.messageId,
    in_reply_to: email.inReplyTo,
    from_addr: sender || email.from,
    to_addrs: email.to,
    cc_addrs: email.cc,
    subject: email.subject,
    text_body: email.text,
    match_method: match?.method ?? null,
    attachments_dropped: dropped && email.attachments.length > 0,
    reply_to: singleReplyTo(email.replyTo),
    references: email.references.length ? email.references : null,
    ...(isAutoReply(email.headers) || match?.method === "auto_ack"
      ? { handled_at: (opts.now?.() ?? new Date()).toISOString(), handled_as: HANDLED_AUTO }
      : {}),
  });
  if (attachments.length) await store.insertAttachments(attachments);
  if (match) await saveStatedNumber(email, match, kind, emailId, insurerRefs, store);

  return {
    outcome: "stored", emailId, agentId: agent.id, claimId: match?.claimId ?? null, kind,
    alias: alias!, claimsMailbox: agent.claims_mailbox, files,
  };
}

// Methods whose match is our own evidence (a token, a thread, plate + insurer). Not
// "insurer_number" (the number is already stored) and not "auto_ack" (a guess).
const SAVES_NUMBER: ReadonlySet<MatchMethod> = new Set(["subject_id", "thread", "plate_insurer"]);

// An insurer's mail filed on a claim that states its claim number ("נפתחה תביעה
// 7426000030052") stores it on the claim when the claim has none, so the insurer's
// later system mail, which carries only that number, files itself (claimByInsurerNumber).
// Only from the insurer, only one stated number (statedRef), never a number another
// claim of the business already holds. A failure here is logged, not thrown: the
// message is stored, and a retry would only see a duplicate.
async function saveStatedNumber(
  email: InboundEmail,
  match: { claimId: string; method: MatchMethod },
  kind: EmailKind,
  emailId: string,
  refs: InsurerRef[],
  store: EmailStore,
): Promise<void> {
  if (!SAVES_NUMBER.has(match.method)) return;
  if (kind !== "insurer" && match.method !== "plate_insurer") return;
  const stated = statedRef([email.subject, email.text], "claim");
  if (!stated) return;
  const n = normalizeRef(stated);
  if (refs.some((r) => r.claimId !== match.claimId && normalizeRef(r.claimNumber) === n)) return;
  try {
    await store.saveStatedClaimNumber(match.claimId, stated, emailId);
  } catch (err) {
    console.error(`insurer claim number not saved (claim ${match.claimId}, email ${emailId})`, err);
  }
}
