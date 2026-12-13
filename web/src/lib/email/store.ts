import type { SupabaseClient } from "@supabase/supabase-js";
import type { FailureStore } from "./failure";
import type { ForwardStatus } from "./forward";
import type { EmailStore } from "./ingest";
import { insurerDomainsOf, sentDomains } from "./plate-match";
import type { MatchMethod } from "./types";

const BUCKET = "claim-docs";

// PostgREST says PGRST204 for a column missing from its schema cache; Postgres says 42703.
function isMissingColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "PGRST204" || error.code === "42703" || /column .* does not exist/i.test(error.message ?? "");
}

/** Records the mailbox-copy outcome on a stored email. Throws on error (before 017: missing column). */
export function supabaseForwardStore(svc: SupabaseClient) {
  return {
    async setForwardStatus(emailId: string, status: ForwardStatus): Promise<void> {
      const { error } = await svc
        .from("claim_emails")
        .update({ forward_status: status, forward_at: new Date().toISOString() })
        .eq("id", emailId);
      if (error) throw error;
    },
  };
}

// EmailStore over Supabase, for the service client (the webhook has no user session).
// Every error is thrown: ingest treats a throw as "try again", and a swallowed read
// error here would look like "no such message" or "no claims" and misfile mail.
export function supabaseEmailStore(svc: SupabaseClient): EmailStore {
  return {
    async hasProviderId(providerId) {
      const { data, error } = await svc.from("claim_emails").select("id").eq("provider_id", providerId).maybeSingle();
      if (error) throw error;
      return !!data;
    },
    async agentByAlias(alias) {
      const { data, error } = await svc
        .from("agents").select("id, claims_mailbox").eq("inbound_alias", alias).maybeSingle();
      if (error) throw error;
      return data ? { id: data.id as string, claims_mailbox: (data.claims_mailbox as string | null) ?? null } : null;
    },
    async claimIds(agentId) {
      const { data, error } = await svc.from("claims").select("id").eq("agent_id", agentId);
      if (error) throw error;
      return (data ?? []).map((c) => c.id as string);
    },
    async insurerRefs(agentId) {
      const { data, error } = await svc
        .from("claims").select("id, status, insurer_claim_number, insurer_policy_number")
        .eq("agent_id", agentId)
        .or("insurer_claim_number.not.is.null,insurer_policy_number.not.is.null");
      if (error) {
        // Before migration 022 the columns do not exist: match as before rather than
        // fail every inbound message. Any other error is thrown (see above).
        if (isMissingColumn(error)) {
          console.error(`insurer numbers read failed (${error.message}) — check that migration 022_claim_insurer_numbers.sql has been applied.`);
          return [];
        }
        throw error;
      }
      return (data ?? []).map((c) => ({
        claimId: c.id as string,
        claimNumber: (c.insurer_claim_number as string | null) ?? null,
        policyNumber: (c.insurer_policy_number as string | null) ?? null,
        closed: c.status === "closed",
      }));
    },
    async threadIndex(agentId) {
      const { data, error } = await svc
        .from("claim_emails").select("message_id, claim_id")
        .eq("agent_id", agentId).not("claim_id", "is", null).not("message_id", "is", null);
      if (error) throw error;
      return new Map((data ?? []).map((r) => [r.message_id as string, r.claim_id as string]));
    },
    async plateClaims(agentId, ownDomains) {
      // Open claims only: a closed claim's car comes back in the next accident.
      // One query: third parties and the claim's sent mail embedded (FKs on claim_id).
      const { data, error } = await svc
        .from("claims")
        .select(
          "id, plate, policy_insurer, at_fault_insurer, client_plate:summary_json->collected->vehicle->>plate, third_parties(plate, insurer), claim_emails(direction, to_addrs)",
        )
        .eq("agent_id", agentId)
        .not("status", "in", "(closed,abandoned)")
        .eq("claim_emails.direction", "outbound");
      if (error) {
        // claims.plate is migration 023. Without it, match as before rather than fail
        // every unmatched inbound message.
        if (isMissingColumn(error)) {
          console.error(`plate match read failed (${error.message}) — check that migration 023_garage_intake.sql has been applied.`);
          return [];
        }
        throw error;
      }
      return (data ?? []).map((c) => {
        const tps = (c.third_parties ?? []) as { plate: string | null; insurer: string | null }[];
        const sent = ((c.claim_emails ?? []) as { to_addrs: string[] | null }[]).flatMap((m) => m.to_addrs ?? []);
        return {
          claimId: c.id as string,
          plates: [c.client_plate as string | null, c.plate as string | null, ...tps.map((t) => t.plate)],
          domains: [
            ...new Set([
              ...insurerDomainsOf([c.policy_insurer as string | null, c.at_fault_insurer as string | null, ...tps.map((t) => t.insurer)]),
              ...sentDomains(sent, ownDomains),
            ]),
          ],
        };
      });
    },
    async saveStatedClaimNumber(claimId, value, emailId) {
      // Only into an empty field: never overwrite what the clerk typed.
      const { data, error } = await svc
        .from("claims").update({ insurer_claim_number: value })
        .eq("id", claimId).is("insurer_claim_number", null).select("id");
      if (error) {
        if (isMissingColumn(error)) return false; // before migration 022
        throw error;
      }
      if (!data?.length) return false;
      await svc.from("claim_events").insert({
        claim_id: claimId,
        type: "insurer_numbers_updated",
        payload_json: { insurer_claim_number: value, source: "email", email_id: emailId },
      });
      return true;
    },
    async recentEmails(agentId, since) {
      const { data, error } = await svc
        .from("claim_emails").select("direction, claim_id, from_addr, to_addrs, match_method")
        .eq("agent_id", agentId).gte("received_at", since);
      if (error) throw error;
      return (data ?? []).map((r) => ({
        direction: r.direction as "outbound" | "inbound",
        claimId: (r.claim_id as string | null) ?? null,
        from: r.from_addr as string,
        to: (r.to_addrs as string[] | null) ?? [],
        matchMethod: (r.match_method as MatchMethod | null) ?? null,
      }));
    },
    async upload(path, bytes, mime) {
      const { error } = await svc.storage.from(BUCKET).upload(path, bytes, {
        contentType: mime ?? "application/octet-stream",
      });
      if (error) throw error;
    },
    async insertEmail(row) {
      const { error } = await svc.from("claim_emails").insert(row);
      if (!error) return;
      // Before migration 018 the reply_to / references columns do not exist; storing
      // the message matters more than keeping them, so retry without the two fields.
      if (isMissingColumn(error)) {
        const { reply_to: _replyTo, references: _references, ...legacy } = row;
        const retry = await svc.from("claim_emails").insert(legacy);
        if (retry.error) throw retry.error;
        return;
      }
      throw error;
    },
    async insertAttachments(rows) {
      const { error } = await svc.from("claim_email_attachments").insert(rows);
      if (error) throw error;
    },
  };
}

// FailureStore over Supabase. handling_status is deliberately not touched.
export function supabaseFailureStore(svc: SupabaseClient): FailureStore {
  return {
    async markDeliveryFailed(providerId) {
      const { data, error } = await svc
        .from("claim_emails")
        .update({ delivery_failed: true })
        .eq("provider_id", providerId)
        .eq("direction", "outbound")
        .eq("delivery_failed", false)
        .select("claim_id");
      if (error) throw error;
      return data?.length ? { claimId: (data[0].claim_id as string | null) ?? null } : null;
    },
    async addTask(claimId, title) {
      const { error } = await svc
        .from("tasks")
        .insert({ claim_id: claimId, title, source: "manual", due_at: new Date().toISOString() });
      if (error) throw error;
    },
  };
}
