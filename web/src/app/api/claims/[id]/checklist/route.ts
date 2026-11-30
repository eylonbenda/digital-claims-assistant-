import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runEngine } from "@/lib/tasks/runner";
import { reportError, serverError } from "@/lib/observability/report";
import { MILESTONE_EVENT } from "@/lib/claims/milestone-dates";
import { isSystemMilestone } from "@/lib/handling/transitions";
import { SYSTEM_MILESTONE_HINT } from "@/lib/handling/copy";
import { LICENCE_ONE_SIDE_KEY } from "@/lib/claims/checklist";

// PATCH /api/claims/[id]/checklist
// Body: { key: string, done: boolean }
// Toggles a milestone tick in claims.checklist_state (jsonb). Also carries the agent's
// "one-sided licence" answer (LICENCE_ONE_SIDE_KEY) — a circumstance, not a milestone.
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body.key !== "string" || typeof body.done !== "boolean") {
    return Response.json(
      { error: "key (string) and done (boolean) required" },
      { status: 400 },
    );
  }

  // System milestones are ticked by the submission confirm / handling routes;
  // a manual tick here would bypass the evidence gates (spec anti-goal).
  if (isSystemMilestone(body.key)) {
    return Response.json({ error: SYSTEM_MILESTONE_HINT }, { status: 403 });
  }

  // RLS verification: auth-scoped select returns null if agent doesn't own this claim.
  const { data: claim } = await supabase
    .from("claims")
    .select("id, checklist_state, status, submitted_at, closed_at")
    .eq("id", id)
    .single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  const current = (claim.checklist_state as Record<string, boolean> | null) ?? {};
  const changed = !!current[body.key] !== body.done;
  const updated = { ...current, [body.key]: body.done };

  const svc = createServiceClient();
  const { error } = await svc
    .from("claims")
    .update({ checklist_state: updated })
    .eq("id", id);
  if (error) {
    return serverError("/api/claims/[id]/checklist", error, { claimId: id });
  }

  // checklist_state keeps only booleans; the *when* goes to claim_events so the owner
  // report can measure car-in → submitted → paid (see lib/claims/milestone-dates.ts).
  // Only on a real change, so a double click doesn't re-date the milestone.
  if (changed && body.key !== LICENCE_ONE_SIDE_KEY) {
    const { error: evErr } = await svc.from("claim_events").insert({
      claim_id: id,
      type: MILESTONE_EVENT,
      payload_json: { key: body.key, done: body.done },
    });
    if (evErr) {
      await reportError("/api/claims/[id]/checklist", evErr, { claimId: id, step: "milestone event" });
    }
  }

  // Status transitions + task spawn/complete now live in the task engine
  // (forward-only; payment_received still closes the claim — engine rule).
  // The licence answer changes which documents are missing, not where the claim
  // stands: re-evaluate the document tasks without advancing the status.
  const engine = await runEngine(
    id,
    body.key === LICENCE_ONE_SIDE_KEY
      ? { type: "doc_uploaded", docType: "drivers_license" }
      : { type: "milestone_ticked", key: body.key, done: body.done },
  );

  return Response.json({ ok: true, status: engine?.status ?? claim.status });
}
