import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { isMissingTableError } from "@/lib/schema-version";
import { emailConfig } from "./config";
import { FORWARD_STATUSES, type ForwardStatus } from "./forward";
import type { EmailKind, MatchMethod } from "./types";

const BUCKET = "claim-docs";
const SIGNED_TTL = 60 * 60; // 1h — same as the claim page's documents
const MIGRATION_HINT = "Check that migration 013_claim_emails.sql has been applied to this database.";

export type EmailRow = {
  id: string;
  kind: EmailKind;
  direction: "outbound" | "inbound";
  delivery_failed: boolean;
  from_addr: string;
  to_addrs: string[];
  cc_addrs: string[];
  subject: string;
  text_body: string | null;
  received_at: string;
  attachments_dropped: boolean;
  // How it got onto its claim; "auto_ack" marks an insurer auto-reply (see isAutoEmail).
  match_method: MatchMethod | null;
  // What the clerk decided about an inbound email (migration 015). Null = not yet.
  handled_at: string | null;
  handled_as: string | null;
  // What happened to the business-mailbox copy (migration 017). Null = unknown.
  forward_status: ForwardStatus | null;
  // RFC 5322 threading headers: this mail's own Message-ID (013), and — read softly,
  // migration 018 — the single bare Reply-To address and the References chain.
  message_id: string | null;
  reply_to: string | null;
  references: string[] | null;
  attachments: { id: string; filename: string; url: string | null }[];
};

const SELECT =
  "id, kind, direction, delivery_failed, from_addr, to_addrs, cc_addrs, subject, text_body, received_at, attachments_dropped, match_method, message_id, claim_email_attachments(id, filename, storage_path)";

type Raw = Omit<EmailRow, "attachments" | "handled_at" | "handled_as" | "forward_status" | "reply_to" | "references"> & {
  claim_email_attachments: { id: string; filename: string; storage_path: string }[] | null;
};

// The rows came through the user's client, so RLS has already proven ownership;
// the service client only mints short-lived links into the private bucket.
async function withLinks(rows: Raw[]): Promise<EmailRow[]> {
  const paths = rows.flatMap((r) => (r.claim_email_attachments ?? []).map((a) => a.storage_path));
  let urlBy = new Map<string, string | null>();
  if (paths.length) {
    const { data } = await createServiceClient().storage.from(BUCKET).createSignedUrls(paths, SIGNED_TTL);
    urlBy = new Map(
      (data ?? []).flatMap((s) => (s.path ? [[s.path, s.error ? null : s.signedUrl] as [string, string | null]] : [])),
    );
  }
  return rows.map(({ claim_email_attachments, ...row }) => ({
    ...row,
    handled_at: null,
    handled_as: null,
    forward_status: null,
    reply_to: null,
    references: null,
    attachments: (claim_email_attachments ?? []).map((a) => ({
      id: a.id,
      filename: a.filename,
      url: urlBy.get(a.storage_path) ?? null,
    })),
  }));
}

function failed(what: string, error: { code?: string | null; message: string }): null {
  console.error(
    `${what} read failed (${error.message})${isMissingTableError(error) ? ` — ${MIGRATION_HINT}` : ""}`,
  );
  return null;
}

// Read apart from the rows on purpose, like the handled state: before migrations 017/018
// this query fails, and the mail must still render — just without a copy status or the
// reply headers. Falls back to the 017 column alone so a missing 018 costs only the latter.
async function withLateColumns(supabase: SupabaseClient, rows: EmailRow[]): Promise<EmailRow[]> {
  const ids = rows.filter((r) => r.direction === "inbound").map((r) => r.id);
  if (!ids.length) return rows;
  type Late = { id: string; forward_status: string | null; reply_to?: string | null; references?: string[] | null };
  let { data, error } = (await supabase
    .from("claim_emails")
    .select("id, forward_status, reply_to, references")
    .in("id", ids)) as { data: Late[] | null; error: { message: string } | null };
  if (error) {
    // 018 not applied yet: keep the copy status (017) and drop only the reply headers.
    console.error(`email reply-header read failed (${error.message}) — check that migration 018_claim_email_reply_to.sql has been applied`);
    ({ data, error } = (await supabase.from("claim_emails").select("id, forward_status").in("id", ids)) as { data: Late[] | null; error: { message: string } | null });
    if (error) {
      console.error(`email forward-status read failed (${error.message}) — check that migration 017_claim_email_forward.sql has been applied`);
      return rows;
    }
  }
  const by = new Map((data ?? []).map((d) => [d.id as string, d]));
  return rows.map((r) => {
    const d = by.get(r.id);
    if (!d) return r;
    const s = d.forward_status as string | null;
    return {
      ...r,
      forward_status: s && (FORWARD_STATUSES as readonly string[]).includes(s) ? (s as ForwardStatus) : null,
      reply_to: (d.reply_to as string | null) ?? null,
      references: (d.references as string[] | null) ?? null,
    };
  });
}

/** Inbound mail not filed on a claim yet, newest first. Null when it cannot be read. */
export async function loadUnmatched(supabase: SupabaseClient): Promise<EmailRow[] | null> {
  const { data, error } = await supabase
    .from("claim_emails")
    .select(SELECT)
    .is("claim_id", null)
    .eq("direction", "inbound")
    .order("received_at", { ascending: false })
    .limit(100);
  if (error) return failed("inbox", error);
  return withLateColumns(supabase, await withLinks((data ?? []) as unknown as Raw[]));
}

/** Everything sent and received on one claim, newest first. Null when it cannot be read. */
export async function loadClaimEmails(supabase: SupabaseClient, claimId: string): Promise<EmailRow[] | null> {
  const { data, error } = await supabase
    .from("claim_emails")
    .select(SELECT)
    .eq("claim_id", claimId)
    .order("received_at", { ascending: false });
  if (error) return failed("claim emails", error);
  const rows = await withLinks((data ?? []) as unknown as Raw[]);

  // Read apart from the rows on purpose: before migration 015 is applied this
  // query fails, and the correspondence must still render. Unknown then means
  // "handled" — no email asks for a status update the database cannot record.
  const { data: handled, error: handledErr } = await supabase
    .from("claim_emails")
    .select("id, handled_at, handled_as")
    .eq("claim_id", claimId);
  if (handledErr) {
    console.error(`email handled-state read failed (${handledErr.message}) — check that migration 015_claim_email_handled.sql has been applied`);
    return withLateColumns(supabase, rows.map((r) => ({ ...r, handled_at: r.received_at })));
  }
  const by = new Map((handled ?? []).map((h) => [h.id as string, h]));
  return withLateColumns(supabase, rows.map((r) => ({
    ...r,
    handled_at: (by.get(r.id)?.handled_at as string | null | undefined) ?? null,
    handled_as: (by.get(r.id)?.handled_as as string | null | undefined) ?? null,
  })));
}

export type EmailFeature = {
  address: string; // the business's system address
  alias: string;
  domain: string;
  claimsMailbox: string | null;
  unmatched: number;
};

// Whether email is on for the signed-in business, and what the shell needs to show
// it. Off (null) when the provider is not configured, the business has no alias, or
// migration 013 has not been applied — never an error.
export async function loadEmailFeature(supabase: SupabaseClient, authUserId: string): Promise<EmailFeature | null> {
  const cfg = emailConfig();
  if (!cfg) return null;
  const { data: me, error } = await supabase
    .from("agents")
    .select("inbound_alias, claims_mailbox")
    .eq("auth_user_id", authUserId)
    .maybeSingle();
  if (error) return failed("email settings", error);
  const alias = (me?.inbound_alias as string | null) ?? null;
  if (!alias) return null;

  const { count, error: countErr } = await supabase
    .from("claim_emails")
    .select("id", { count: "exact", head: true })
    .is("claim_id", null)
    .eq("direction", "inbound");
  if (countErr) return failed("inbox count", countErr);

  return {
    address: `${alias}@${cfg.inboundDomain}`,
    alias,
    domain: cfg.inboundDomain,
    claimsMailbox: (me?.claims_mailbox as string | null) ?? null,
    unmatched: count ?? 0,
  };
}
