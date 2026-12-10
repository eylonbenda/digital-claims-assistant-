import { createClient } from "@/lib/supabase/server";
import { serverError } from "@/lib/observability/report";
import { runEngine } from "@/lib/tasks/runner";
import { EV_INTAKE_CONFIRMED } from "@/lib/intake/intake";

const WHERE = "/api/claims/[id]/intake";

// PATCH /api/claims/[id]/intake  { client_name, client_phone? }
// The clerk turns a car photographed in the yard into a claim. From here it is an
// ordinary claim: the client link works and the task engine starts (finish_wizard).
// Session client throughout — the claims policy proves it is this business's.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { client_name?: unknown; client_phone?: unknown } | null;
  const name = typeof body?.client_name === "string" ? body.client_name.trim() : "";
  const phone = typeof body?.client_phone === "string" ? body.client_phone.trim() : "";
  if (!name) return Response.json({ error: "יש להזין את שם הלקוח" }, { status: 400 });
  if (name.length > 120 || phone.length > 30) return Response.json({ error: "ערך ארוך מדי" }, { status: 400 });

  const { data: claim } = await supabase.from("claims").select("id, intake_pending").eq("id", id).single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });
  if (!claim.intake_pending) return Response.json({ error: "התיק כבר נפתח" }, { status: 409 });

  const { error } = await supabase
    .from("claims")
    .update({ client_name: name, client_phone: phone || null, intake_pending: false })
    .eq("id", id)
    .eq("intake_pending", true);
  if (error) return serverError(WHERE, error, { claimId: id, step: "update" });

  const { error: evErr } = await supabase.from("claim_events").insert({ claim_id: id, type: EV_INTAKE_CONFIRMED, payload_json: null });
  if (evErr) return serverError(WHERE, evErr, { claimId: id, step: "event" });

  await runEngine(id, { type: "claim_created" });
  return Response.json({ ok: true });
}
