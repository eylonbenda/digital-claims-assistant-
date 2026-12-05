import { createServiceClient } from "@/lib/supabase/service";
import { sniffFileType } from "@/lib/files/sniff";
import { storeClaimDocument } from "@/lib/claims/store-document";
import { supersedeOthers } from "@/lib/claims/replace";
import { recordDocAmounts, wantsDocAmounts } from "@/lib/demand/suggest-on-file";
import { runEngine } from "@/lib/tasks/runner";
import { reportError, serverError } from "@/lib/observability/report";
import { loadActiveShare } from "@/lib/shares/load";
import { EV_SHARE_REPORT, SHARE_MAX_UPLOADS, SHARE_UPLOAD_TYPE } from "@/lib/shares/share";

export const runtime = "nodejs";
// On a demand claim the report is read for its amounts (bounded at 25s) before the reply.
export const maxDuration = 60;

const WHERE = "/api/shares/[token]/report";
const MAX_BYTES = 20 * 1024 * 1024; // 20MB — appraiser reports are multi-page PDFs
const INVALID = "הקישור אינו תקף עוד. בקשו קישור חדש ממי ששלח אותו.";

// POST /api/shares/[token]/report  (no login — gated by the share token)
// FormData: { file: File }. Always filed as the appraiser's report; the caller
// cannot choose a type, read anything back, or touch another claim.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }

  const svc = createServiceClient();
  const share = await loadActiveShare(svc, token, new Date());
  if (!share) return Response.json({ error: INVALID }, { status: 404 });

  const { data: claim } = await svc
    .from("claims")
    .select("id, status, claim_type")
    .eq("id", share.claim_id)
    .single();
  if (!claim || claim.status === "closed") return Response.json({ error: INVALID }, { status: 404 });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "לא צורף קובץ" }, { status: 400 });
  if (file.size === 0) return Response.json({ error: "הקובץ ריק" }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "הקובץ גדול מדי (עד 20MB)" }, { status: 413 });

  const { count, error: countErr } = await svc
    .from("claim_events")
    .select("id", { count: "exact", head: true })
    .eq("claim_id", claim.id)
    .eq("type", EV_SHARE_REPORT)
    .eq("payload_json->>share_id", share.id);
  if (countErr) return serverError(WHERE, countErr, { claimId: claim.id, step: "count" });
  if ((count ?? 0) >= SHARE_MAX_UPLOADS) {
    return Response.json({ error: "הועלו כבר מספר קבצים דרך הקישור הזה. בקשו קישור חדש." }, { status: 429 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffFileType(bytes);
  if (!kind) {
    return Response.json({ error: "סוג קובץ לא נתמך — צרפו PDF או תמונה (JPG/PNG/HEIC)" }, { status: 415 });
  }

  const type = SHARE_UPLOAD_TYPE;
  const doc = await storeClaimDocument(svc, claim.id, type, bytes, kind);
  if ("error" in doc) return serverError(WHERE, doc.error, { claimId: claim.id, step: doc.step });

  // Recorded first: it is both the audit trail ("this came through the link") and
  // what the upload cap counts.
  const { error: evErr } = await svc.from("claim_events").insert({
    claim_id: claim.id,
    type: EV_SHARE_REPORT,
    payload_json: { share_id: share.id, doc_id: doc.id },
  });
  if (evErr) await reportError(WHERE, evErr, { claimId: claim.id, step: "event" });

  // From here on, the same follow-ups as a clerk's upload of the same type.
  await runEngine(claim.id, { type: "doc_uploaded", docType: type });
  await supersedeOthers(svc, { claimId: claim.id, type, newId: doc.id, where: WHERE });
  if (wantsDocAmounts(type, claim.claim_type)) {
    await recordDocAmounts(svc, claim.id, doc.id, type, bytes, kind);
  }

  return Response.json({ ok: true });
}
