import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@/lib/observability/report";
import { EV_INTAKE, MAX_INTAKES_PER_DAY, isIntakeToken, matchByPlate } from "./intake";

export type IntakeAgent = { id: string; name: string | null };

/** The business behind a capture link, or null (malformed, unknown, rotated, or migration 023 missing). */
export async function loadIntakeAgent(svc: SupabaseClient, token: string): Promise<IntakeAgent | null> {
  if (!isIntakeToken(token)) return null;
  const { data } = await svc.from("agents").select("id, name").eq("intake_token", token).maybeSingle();
  if (!data) return null;
  const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : null;
  return { id: data.id as string, name };
}

const OPEN = "(closed,abandoned)";

/** The newest open claim of this business carrying the plate — the workshop's, the client's or the clerk's. */
export async function findOpenClaimByPlate(
  svc: SupabaseClient,
  agentId: string,
  plate: string,
): Promise<{ id: string; pending: boolean } | null> {
  const { data, error } = await svc
    .from("claims")
    .select(
      "id, created_at, intake_pending, plate, collected_plate:summary_json->collected->vehicle->>plate, form_plate:summary_json->form_data->vehicle->>plate",
    )
    .eq("agent_id", agentId)
    .not("status", "in", OPEN);
  if (error) throw error;
  const rows = (data ?? []) as {
    id: string; created_at: string; intake_pending: boolean;
    plate: string | null; collected_plate: string | null; form_plate: string | null;
  }[];
  const id = matchByPlate(
    rows.map((r) => ({ id: r.id, created_at: r.created_at, plates: [r.plate, r.collected_plate, r.form_plate] })),
    plate,
  );
  if (!id) return null;
  return { id, pending: rows.find((r) => r.id === id)!.intake_pending };
}

export type IntakeResult =
  | { ok: true; claimId: string; created: boolean }
  | { ok: false; reason: "limit" };

/**
 * The claim a photographed car belongs to: an open claim with its plate, or a new
 * pending one. The capture link gets the same answer either way — it must never
 * learn that a claim exists.
 */
export async function findOrCreateIntake(
  svc: SupabaseClient,
  agentId: string,
  plate: string,
  now: Date,
): Promise<IntakeResult> {
  const found = await findOpenClaimByPlate(svc, agentId, plate);
  let claimId = found?.id ?? null;
  const created = !found;

  if (!claimId) {
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error: countErr } = await svc
      .from("claims")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", agentId)
      .not("plate", "is", null)
      .gte("created_at", since);
    if (countErr) throw countErr;
    if ((count ?? 0) >= MAX_INTAKES_PER_DAY) return { ok: false, reason: "limit" };

    const { data: claim, error } = await svc
      .from("claims")
      .insert({ agent_id: agentId, plate, intake_pending: true })
      .select("id")
      .single();
    if (error || !claim) throw error ?? new Error("intake claim insert returned no row");
    claimId = claim.id as string;
  }

  const { error: evErr } = await svc.from("claim_events").insert({
    claim_id: claimId,
    type: EV_INTAKE,
    payload_json: { created },
  });
  if (evErr) await reportError("/api/intake/[token]", evErr, { claimId, step: "event" });

  return { ok: true, claimId, created };
}
