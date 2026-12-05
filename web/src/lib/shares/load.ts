import type { SupabaseClient } from "@supabase/supabase-js";
import { isShareToken, shareState } from "./share";

export type ActiveShare = { id: string; claim_id: string; expires_at: string };

/**
 * The share behind a token, or null when the token is malformed, unknown, revoked
 * or expired — callers answer all four the same way, so a link never says which.
 * A database error (migration 020 not applied) also reads as null.
 */
export async function loadActiveShare(svc: SupabaseClient, token: string, now: Date): Promise<ActiveShare | null> {
  if (!isShareToken(token)) return null;
  const { data } = await svc
    .from("claim_shares")
    .select("id, claim_id, expires_at, revoked_at")
    .eq("token", token)
    .maybeSingle();
  if (!data || shareState(data, now) !== "active") return null;
  return { id: data.id as string, claim_id: data.claim_id as string, expires_at: data.expires_at as string };
}
