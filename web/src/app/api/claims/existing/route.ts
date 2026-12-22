import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { reportError, serverError } from "@/lib/observability/report";
import { planExistingClaim } from "@/lib/claims/existing";

const ROUTE = "POST /api/claims/existing";

// POST /api/claims/existing
// Body: ExistingClaimInput (lib/claims/existing.ts).
// A claim the clerk already sent to the insurer before using Opentik: it comes in
// at the status she picks, with its send date and the address it went to, and no
// link goes to the client. 201 { id }.
export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "invalid body" }, { status: 400 });

  const svc = createServiceClient();
  const { data: agent, error: agentErr } = await svc
    .from("agents")
    .select("id")
    .eq("auth_user_id", user.id)
    .maybeSingle();
  if (agentErr) return serverError(ROUTE, agentErr, { step: "agent" });
  // An existing claim belongs to a business that already works here: open a new claim first.
  if (!agent) return Response.json({ error: "העסק עוד לא הוגדר. יש לפתוח קודם תיק חדש." }, { status: 400 });

  const plan = planExistingClaim(body, agent.id as string, new Date());
  if ("error" in plan) return Response.json({ error: plan.error }, { status: 400 });

  const { data: claim, error } = await svc.from("claims").insert(plan.claim).select("id").single();
  if (error || !claim) return serverError(ROUTE, error ?? "claim insert returned no row", { step: "claim" });
  const id = claim.id as string;

  // The send record is what lets a reminder go to the insurer (compose allow-list) and
  // what the reminder counts from: without it the claim is half there, so undo it.
  const { error: evErr } = await svc
    .from("claim_events")
    .insert(plan.events.map((e) => ({ claim_id: id, ...e })));
  if (evErr) {
    await svc.from("claims").delete().eq("id", id);
    return serverError(ROUTE, evErr, { claimId: id, step: "events" });
  }

  // Best-effort from here: the claim stands without them, and the clerk sees it.
  if (plan.thirdParty) {
    const { error: tpErr } = await svc.from("third_parties").insert({ claim_id: id, ...plan.thirdParty });
    if (tpErr) await reportError(ROUTE, tpErr, { claimId: id, step: "third_party" });
  }
  if (plan.followUp) {
    const { error: taskErr } = await svc.from("tasks").insert({ claim_id: id, source: "template", ...plan.followUp });
    if (taskErr) await reportError(ROUTE, taskErr, { claimId: id, step: "follow_up" });
  }

  return Response.json({ id }, { status: 201 });
}
