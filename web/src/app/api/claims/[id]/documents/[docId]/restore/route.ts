import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { reportError, serverError } from "@/lib/observability/report";

const ROUTE = "/api/claims/[id]/documents/[docId]/restore";

// POST /api/claims/[id]/documents/[docId]/restore — bring back a document a newer
// upload replaced (migration 019). The newer file stays: both are then in force, and
// the clerk deletes or retypes the one she doesn't want. Ownership through RLS (the
// auth client's reads); the write needs the service client.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string; docId: string }> }) {
  const { id, docId } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { data: claim } = await supabase.from("claims").select("id, status").eq("id", id).maybeSingle();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });
  if (claim.status === "closed") return Response.json({ error: "claim is closed" }, { status: 409 });

  // Read by id whatever its state — a replaced row is exactly what this restores.
  const { data: doc } = await supabase
    .from("claim_documents")
    .select("id, type, superseded_at")
    .eq("id", docId)
    .eq("claim_id", id)
    .maybeSingle();
  if (!doc) return Response.json({ error: "not found" }, { status: 404 });
  if (!doc.superseded_at) return Response.json({ ok: true });

  const svc = createServiceClient();
  const { error } = await svc
    .from("claim_documents")
    .update({ superseded_at: null, superseded_by: null })
    .eq("id", doc.id);
  if (error) return serverError(ROUTE, error, { claimId: id, step: "restore" });

  const { error: evErr } = await svc.from("claim_events").insert({
    claim_id: id,
    type: "document_restored",
    payload_json: { id: doc.id, type: doc.type },
  });
  if (evErr) await reportError(ROUTE, evErr, { claimId: id, step: "event" });

  return Response.json({ ok: true });
}
