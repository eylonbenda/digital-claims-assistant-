import { createServiceClient } from "@/lib/supabase/service";
import { sniffFileType } from "@/lib/files/sniff";
import { storeClaimDocument } from "@/lib/claims/store-document";
import { activeDocuments } from "@/lib/claims/active-documents";
import { runEngine } from "@/lib/tasks/runner";
import { serverError } from "@/lib/observability/report";
import { INVALID_LINK, MAX_INTAKE_PHOTOS, MAX_PHOTO_BYTES, parseIntakePlate } from "@/lib/intake/intake";
import { findOpenClaimByPlate, loadIntakeAgent } from "@/lib/intake/load";

export const runtime = "nodejs";

const WHERE = "/api/intake/[token]/photo";
const TYPE = "car_photo";

// POST /api/intake/[token]/photo   FormData { plate, file }   (no login)
// One car photo onto the claim POST /api/intake/[token] chose for this plate. The
// claim is looked up again by plate, so the link never holds a claim id.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }

  const svc = createServiceClient();
  const agent = await loadIntakeAgent(svc, token);
  if (!agent) return Response.json({ error: INVALID_LINK }, { status: 404 });

  const form = await request.formData().catch(() => null);
  const plate = parseIntakePlate(form?.get("plate"));
  const file = form?.get("file");
  if (!plate || !(file instanceof File)) return Response.json({ error: "חסר מספר רישוי או תמונה" }, { status: 400 });
  if (file.size === 0) return Response.json({ error: "התמונה ריקה" }, { status: 400 });
  if (file.size > MAX_PHOTO_BYTES) return Response.json({ error: "התמונה גדולה מדי (עד 8MB)" }, { status: 413 });

  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffFileType(bytes);
  if (!kind || kind === "pdf") return Response.json({ error: "אפשר לצרף רק תמונות" }, { status: 415 });

  let claim: { id: string; pending: boolean } | null;
  try {
    claim = await findOpenClaimByPlate(svc, agent.id, plate);
  } catch (err) {
    return serverError(WHERE, err, { step: "find" });
  }
  // The car was never registered (or its claim closed in between): start over.
  if (!claim) return Response.json({ error: "הרכב לא נמצא — התחילו מחדש מהקלדת מספר הרישוי" }, { status: 409 });

  const { count, error: countErr } = await activeDocuments(svc
    .from("claim_documents")
    .select("id", { count: "exact", head: true }))
    .eq("claim_id", claim.id)
    .eq("type", TYPE);
  if (countErr) return serverError(WHERE, countErr, { claimId: claim.id, step: "count" });
  if ((count ?? 0) >= MAX_INTAKE_PHOTOS) {
    return Response.json({ error: `לרכב הזה יש כבר ${MAX_INTAKE_PHOTOS} תמונות` }, { status: 429 });
  }

  const doc = await storeClaimDocument(svc, claim.id, TYPE, bytes, kind);
  if ("error" in doc) return serverError(WHERE, doc.error, { claimId: claim.id, step: doc.step });

  // A pending intake has no client and no tasks yet; the engine starts when the
  // clerk confirms it. A real claim reacts to the new photo as to any upload.
  if (!claim.pending) await runEngine(claim.id, { type: "doc_uploaded", docType: TYPE });

  // The new photo's id — the capture screen lists the ones it shot when it asks
  // for an appraiser link (/api/intake/[token]/share). It names only this upload.
  return Response.json({ ok: true, id: doc.id });
}
