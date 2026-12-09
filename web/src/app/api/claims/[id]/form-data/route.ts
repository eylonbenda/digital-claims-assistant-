import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { ClaimData } from "@/lib/formfill/types";
import { reportError, serverError } from "@/lib/observability/report";
import { generateDemandForm } from "@/lib/demand/generate";
import { DEMAND_TRACK } from "@/lib/demand/inputs";
import { validateDamages } from "@/lib/demand/damages";
import { refreshStoredAccidentNotices } from "@/lib/formfill/store";

export const runtime = "nodejs"; // the demand-form render reads the Hebrew font from disk
// Bounds the inline demand-form and accident-notice regeneration.
export const maxDuration = 60;

// PATCH /api/claims/[id]/form-data
// Body: { form_data: ClaimData }
// The agent's corrected/completed canonical claim data used to fill the accident-notice
// form. Stored in summary_json.form_data; the original summary_json.collected (the client's
// submission) is left untouched for audit. The form routes fill from form_data when present,
// and the accident notices already stored on the claim are refilled from it here.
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
  const formData = body?.form_data as ClaimData | undefined;
  if (!formData || typeof formData !== "object" || Array.isArray(formData)) {
    return Response.json({ error: "form_data object required" }, { status: 400 });
  }

  const damagesCheck = validateDamages((formData as Record<string, unknown>).damages);
  if (!damagesCheck.ok) return Response.json({ error: damagesCheck.error }, { status: 400 });

  // RLS verify ownership + read current summary_json so we merge instead of clobber.
  const { data: claim } = await supabase
    .from("claims")
    .select("id, summary_json, claim_type")
    .eq("id", id)
    .single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  const summary = (claim.summary_json as Record<string, unknown> | null) ?? {};

  const svc = createServiceClient();
  const { error } = await svc
    .from("claims")
    .update({ summary_json: { ...summary, form_data: formData } })
    .eq("id", id);
  if (error) return serverError("/api/claims/[id]/form-data", error, { claimId: id });

  await svc.from("claim_events").insert({
    claim_id: id,
    type: "form_data_edited",
    payload_json: { by: user.email ?? null },
  });

  // Keep the demand form in step with the saved damages. Inline (not after()) so the client's
  // router.refresh() right after this response sees the new PDF, amounts and checklist.
  // generateDemandForm never throws; the catch is defensive and never fails the save.
  if (claim.claim_type === DEMAND_TRACK) {
    try {
      await generateDemandForm(id);
    } catch (e) {
      await reportError("/api/claims/[id]/form-data", e, { claimId: id, step: "demand form" });
    }
  }

  // Refill the accident notice(s) already in the case file from the saved fields, inline for
  // the same reason. Without this the stored PDF stays the one filled at submit, and an
  // agent who opens it after saving sees none of the edits.
  const refreshedForms = await refreshStoredAccidentNotices(id, formData);

  return Response.json({ ok: true, refreshed_forms: refreshedForms });
}
