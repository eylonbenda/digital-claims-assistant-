import type { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { licenceOneSide } from "@/lib/claims/checklist";
import { SUBMITTED_STATUSES } from "@/lib/collection/submit";
import { consentTemplateFor, fillConsentForm } from "@/lib/formfill/consent";
import { effectiveClaimData, type ClaimSummaryJson } from "@/lib/formfill/effective";

export const runtime = "nodejs"; // needs fs to read the template PDF + font

// GET — client-side, by the claim's access token (the same trust as the follow-up
// link it is shown on): the consent form pre-filled with the client's own details,
// to sign and upload back. Served only while the claim actually asks for it — a
// submitted claim running on a one-sided licence — so the token is not a general
// "download my details" endpoint.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }

  const svc = createServiceClient();
  const { data: claim } = await svc
    .from("claims")
    .select("id, status, claim_type, policy_insurer, summary_json, checklist_state")
    .eq("access_token", token)
    .single();
  if (
    !claim ||
    !SUBMITTED_STATUSES.has(claim.status) ||
    !licenceOneSide(claim.summary_json, claim.checklist_state)
  ) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  const { data: tpRows } = await svc.from("third_parties").select("insurer").eq("claim_id", claim.id);
  const template = consentTemplateFor({
    claimType: claim.claim_type,
    policyInsurer: claim.policy_insurer,
    tpInsurer: tpRows?.[0]?.insurer ?? null,
  });
  const claimData = effectiveClaimData(claim.summary_json as ClaimSummaryJson);
  if (!template || !claimData) return Response.json({ error: "not found" }, { status: 404 });

  const pdf = new Uint8Array(await fillConsentForm(template, claimData));
  return new Response(new Blob([pdf], { type: "application/pdf" }), {
    headers: {
      "content-disposition": `inline; filename="consent-form.pdf"`,
      "cache-control": "private, no-store",
    },
  });
}
