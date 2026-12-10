import { createServiceClient } from "@/lib/supabase/service";
import { activeDocuments } from "@/lib/claims/active-documents";
import { serverError } from "@/lib/observability/report";
import { INVALID_LINK, parseDocIds, parseIntakePlate } from "@/lib/intake/intake";
import { findOpenClaimByPlate, loadIntakeAgent } from "@/lib/intake/load";
import { shareExpiry } from "@/lib/shares/share";

const WHERE = "/api/intake/[token]/share";
// Photos older than this can't be put on a capture-screen link: it is for the car
// that was just shot, not for collecting ids over time.
const FRESH_MS = 24 * 60 * 60 * 1000;

// POST /api/intake/[token]/share  { plate, doc_ids }   (no login)
// "שליחה לשמאי" on the capture screen: an appraiser link (/s/<token>) that shows
// exactly the photos this session uploaded — ids the photo route returned to it —
// and nothing else of the claim. It is a separate share row, so the clerk's own
// link keeps working. Every id must be a fresh car photo on the plate's claim.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }

  const svc = createServiceClient();
  const agent = await loadIntakeAgent(svc, token);
  if (!agent) return Response.json({ error: INVALID_LINK }, { status: 404 });

  const body = (await request.json().catch(() => null)) as { plate?: unknown; doc_ids?: unknown } | null;
  const plate = parseIntakePlate(body?.plate);
  const docIds = parseDocIds(body?.doc_ids);
  if (!plate || !docIds) return Response.json({ error: "בקשה לא תקינה" }, { status: 400 });

  let claim: { id: string } | null;
  try {
    claim = await findOpenClaimByPlate(svc, agent.id, plate);
  } catch (err) {
    return serverError(WHERE, err, { step: "find" });
  }
  if (!claim) return Response.json({ error: "הרכב לא נמצא — התחילו מחדש" }, { status: 409 });

  const since = new Date(Date.now() - FRESH_MS).toISOString();
  const { data: owned, error: readErr } = await activeDocuments(svc
    .from("claim_documents")
    .select("id"))
    .eq("claim_id", claim.id)
    .eq("type", "car_photo")
    .gte("uploaded_at", since)
    .in("id", docIds);
  if (readErr) return serverError(WHERE, readErr, { claimId: claim.id, step: "verify" });
  // One foreign id fails the whole request: the caller only ever holds ids it uploaded.
  if ((owned ?? []).length !== docIds.length) return Response.json({ error: "בקשה לא תקינה" }, { status: 400 });

  const { data: share, error } = await svc
    .from("claim_shares")
    .insert({ claim_id: claim.id, expires_at: shareExpiry(new Date()).toISOString(), doc_ids: docIds })
    .select("token")
    .single();
  if (error || !share) return serverError(WHERE, error ?? "share insert returned no row", { claimId: claim.id, step: "insert" });

  return Response.json({ ok: true, token: share.token });
}
