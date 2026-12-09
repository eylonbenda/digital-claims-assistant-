import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { planRefsUpdate } from "@/lib/email/insurer-ref";
import { serverError } from "@/lib/observability/report";

// PATCH /api/claims/[id]/insurer-numbers
// Body: { insurer_claim_number?: string | null, insurer_policy_number?: string | null }
// The insurer's own claim and policy number (migration 022). Inbound mail whose subject
// carries one of them is filed on this claim (matchClaim, "insurer_number").
// Allowed on closed claims too: the number often arrives with the last letters.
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

  const plan = planRefsUpdate(await request.json().catch(() => null));
  if ("error" in plan) return Response.json({ error: plan.error }, { status: 400 });

  // RLS probe: auth-scoped select returns null if the agent doesn't own this claim.
  const { data: claim } = await supabase.from("claims").select("id").eq("id", id).single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  const svc = createServiceClient();
  const { error } = await svc.from("claims").update(plan.update).eq("id", id);
  if (error) return serverError("/api/claims/[id]/insurer-numbers", error, { claimId: id });

  await svc.from("claim_events").insert({
    claim_id: id,
    type: "insurer_numbers_updated",
    payload_json: plan.update,
  });

  return Response.json({ ok: true, ...plan.update });
}
