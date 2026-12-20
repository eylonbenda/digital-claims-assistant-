import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { reportError, serverError } from "@/lib/observability/report";
import { runEngine } from "@/lib/tasks/runner";
import { EV_INTAKE_MERGED } from "@/lib/intake/intake";

const WHERE = "/api/claims/[id]/intake/merge";

// POST /api/claims/[id]/intake/merge  { target_id }
// A pending intake that belongs to another claim (a mistyped plate, or a client
// who opened the claim under a different plate): its photos move to the target
// and the empty intake is removed. Storage objects stay where they are — rows
// point at them by path, and the path is not read for ownership.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { target_id?: unknown } | null;
  const targetId = typeof body?.target_id === "string" ? body.target_id : "";
  if (!targetId || targetId === id) return Response.json({ error: "יש לבחור תיק אחר" }, { status: 400 });

  // Both reads on the session client: RLS proves both claims are this business's.
  const [{ data: source }, { data: target }] = await Promise.all([
    supabase.from("claims").select("id, intake_pending, plate").eq("id", id).single(),
    supabase.from("claims").select("id, status, plate").eq("id", targetId).single(),
  ]);
  if (!source || !target) return Response.json({ error: "not found" }, { status: 404 });
  if (!source.intake_pending) return Response.json({ error: "אפשר לצרף רק רכב שעדיין לא נפתח כתיק" }, { status: 409 });
  if (target.status === "closed" || target.status === "abandoned") {
    return Response.json({ error: "התיק שנבחר סגור" }, { status: 409 });
  }

  const { data: moved, error: moveErr } = await supabase
    .from("claim_documents")
    .update({ claim_id: targetId })
    .eq("claim_id", id)
    .select("id");
  if (moveErr) return serverError(WHERE, moveErr, { claimId: id, step: "move" });

  if (!target.plate && source.plate) {
    const { error } = await supabase.from("claims").update({ plate: source.plate }).eq("id", targetId);
    if (error) await reportError(WHERE, error, { claimId: targetId, step: "plate" });
  }

  const { error: evErr } = await supabase.from("claim_events").insert({
    claim_id: targetId,
    type: EV_INTAKE_MERGED,
    payload_json: { from: id, photos: (moved ?? []).length },
  });
  if (evErr) await reportError(WHERE, evErr, { claimId: targetId, step: "event" });

  // The intake is empty now; its events and tasks go with it (on delete cascade).
  const { error: delErr } = await createServiceClient().from("claims").delete().eq("id", id).eq("intake_pending", true);
  if (delErr) await reportError(WHERE, delErr, { claimId: id, step: "delete source" });

  if ((moved ?? []).length) await runEngine(targetId, { type: "doc_uploaded", docType: "car_photo" });
  return Response.json({ ok: true, target_id: targetId });
}
