import type { SupabaseClient } from "@supabase/supabase-js";
import { isShareToken, shareState } from "./share";

export type ActiveShare = {
  id: string;
  claim_id: string;
  expires_at: string;
  // A link made on the capture screen shows only these photos (migration 023);
  // null = every car photo on the claim.
  doc_ids: string[] | null;
};

/**
 * The share behind a token, or null when the token is malformed, unknown, revoked
 * or expired — callers answer all four the same way, so a link never says which.
 * A database error (migration 020 not applied) also reads as null.
 */
export async function loadActiveShare(svc: SupabaseClient, token: string, now: Date): Promise<ActiveShare | null> {
  if (!isShareToken(token)) return null;
  const { data } = await svc
    .from("claim_shares")
    // "*": doc_ids exists only from migration 023, and a link must keep working before it.
    .select("*")
    .eq("token", token)
    .maybeSingle();
  if (!data || shareState(data, now) !== "active") return null;
  const docIds = Array.isArray(data.doc_ids) ? (data.doc_ids as string[]) : null;
  return { id: data.id as string, claim_id: data.claim_id as string, expires_at: data.expires_at as string, doc_ids: docIds };
}
