import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runEngine } from "@/lib/tasks/runner";
import { reportError, serverError } from "@/lib/observability/report";
import { AGENT_DOC_TYPES } from "@/lib/claims/agent-doc-types";
import { sniffFileType } from "@/lib/files/sniff";
import { recordDocAmounts, wantsDocAmounts } from "@/lib/demand/suggest-on-file";
import { deletionPlan, type FileRow } from "@/lib/claims/shared-files";
import { restoreReplacedBy, supersedeOthers } from "@/lib/claims/replace";

export const runtime = "nodejs";
// Re-filing a document as the appraiser report or fee invoice reads its amounts (bounded at 25s).
export const maxDuration = 60;

const BUCKET = "claim-docs";
const ROUTE = "/api/claims/[id]/documents/[docId]";

type Ctx = { params: Promise<{ id: string; docId: string }> };

// Loads the document through the auth client, so RLS (claim_belongs_to_me) is the
// ownership check: another agent's document reads as not found.
async function loadOwned(id: string, docId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: Response.json({ error: "unauthorized" }, { status: 401 }) };

  const { data: claim } = await supabase
    .from("claims")
    .select("id, status, claim_type")
    .eq("id", id)
    .single();
  if (!claim) return { error: Response.json({ error: "not found" }, { status: 404 }) };
  if (claim.status === "closed") {
    return { error: Response.json({ error: "claim is closed" }, { status: 409 }) };
  }

  const { data: doc } = await supabase
    .from("claim_documents")
    .select("id, type, storage_path, uploaded_at")
    .eq("id", docId)
    .eq("claim_id", id)
    .single();
  if (!doc) return { error: Response.json({ error: "not found" }, { status: 404 }) };

  return { doc, claimType: (claim as { claim_type?: unknown }).claim_type };
}

// DELETE /api/claims/[id]/documents/[docId] — remove a file uploaded by mistake
// (by the agent or the client). Row first, then the Storage object: a failed
// object delete leaves an orphan blob nobody can reach, never a row pointing at
// nothing. The checklist is computed live from the rows, so the item flips back to
// missing on the next render. The task engine is forward-only — a chase task
// already completed by this doc stays done.
// One file can carry several rows (a report that holds the fee invoice): deleting
// the file's original takes the other rows with it; deleting another row leaves
// the file (lib/claims/shared-files.ts).
export async function DELETE(_request: Request, { params }: Ctx) {
  const { id, docId } = await params;
  const owned = await loadOwned(id, docId);
  if (owned.error) return owned.error;
  const doc = owned.doc as FileRow;

  const svc = createServiceClient();
  const { data: onPath, error: pathErr } = await svc
    .from("claim_documents")
    .select("id, type, storage_path, uploaded_at")
    .eq("claim_id", id)
    .eq("storage_path", doc.storage_path);
  if (pathErr) return serverError(ROUTE, pathErr, { claimId: id, step: "rows on file" });
  const rows = (onPath ?? []) as FileRow[];
  const plan = deletionPlan(doc, rows.some((r) => r.id === doc.id) ? rows : [doc, ...rows]);

  // What these rows replaced comes back before they go (the FK would clear the link).
  await restoreReplacedBy(svc, { claimId: id, replacerIds: plan.rowIds, where: ROUTE });
  const { error: delErr } = await svc.from("claim_documents").delete().in("id", plan.rowIds);
  if (delErr) return serverError(ROUTE, delErr, { claimId: id, step: "delete row" });

  if (plan.removeObject) {
    const { error: rmErr } = await svc.storage.from(BUCKET).remove([doc.storage_path]);
    if (rmErr) await reportError(ROUTE, rmErr, { claimId: id, step: "remove object" });
  }

  const typeById = new Map(rows.map((r) => [r.id, r.type]));
  const { error: evErr } = await svc.from("claim_events").insert(
    plan.rowIds.map((rowId) => ({
      claim_id: id,
      type: "document_deleted",
      payload_json: { type: rowId === doc.id ? doc.type : typeById.get(rowId) },
    })),
  );
  if (evErr) await reportError(ROUTE, evErr, { claimId: id, step: "event" });

  return Response.json({ ok: true, deleted: plan.rowIds.length });
}

// PATCH /api/claims/[id]/documents/[docId]  { type } — re-file a document under the
// right type (e.g. a vehicle registration uploaded as the driving licence). The
// Storage path keeps the original type segment; nothing reads type from the path.
export async function PATCH(request: Request, { params }: Ctx) {
  const { id, docId } = await params;
  const body = (await request.json().catch(() => null)) as { type?: unknown } | null;
  const type = body?.type;
  if (typeof type !== "string" || !AGENT_DOC_TYPES.has(type)) {
    return Response.json({ error: `invalid document type: ${String(type)}` }, { status: 400 });
  }

  const owned = await loadOwned(id, docId);
  if (owned.error) return owned.error;
  const { doc, claimType } = owned;
  if (doc.type === type) return Response.json({ ok: true, type, replaced: [] });

  const svc = createServiceClient();
  // Moving away from its type: whatever this file replaced there (a photo misread as
  // the vehicle licence) comes back into force.
  await restoreReplacedBy(svc, { claimId: id, replacerIds: [doc.id], where: ROUTE });
  const { error: upErr } = await svc.from("claim_documents").update({ type }).eq("id", doc.id);
  if (upErr) return serverError(ROUTE, upErr, { claimId: id, step: "update type" });

  const { error: evErr } = await svc.from("claim_events").insert({
    claim_id: id,
    type: "document_retyped",
    payload_json: { from: doc.type, to: type },
  });
  if (evErr) await reportError(ROUTE, evErr, { claimId: id, step: "event" });

  // The doc now satisfies its new type — let the engine complete what it covers.
  await runEngine(id, { type: "doc_uploaded", docType: type });
  // Corrected into a single-file type that already has a file: this one replaces it.
  const replaced = await supersedeOthers(svc, { claimId: id, type, newId: doc.id, where: ROUTE });

  // A file corrected to the appraiser report or fee invoice gets the same reading an upload does.
  // Best-effort: a missing object or unreadable file only means no suggestion.
  if (wantsDocAmounts(type, claimType)) {
    const { data: blob } = await svc.storage.from(BUCKET).download(doc.storage_path);
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const kind = sniffFileType(bytes);
      if (kind) await recordDocAmounts(svc, id, doc.id, type, bytes, kind);
    }
  }

  return Response.json({ ok: true, type, replaced });
}
