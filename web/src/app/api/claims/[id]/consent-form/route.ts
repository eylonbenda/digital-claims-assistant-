import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { consentTemplateFor, fillConsentForm } from "@/lib/formfill/consent";
import { effectiveClaimData, type ClaimSummaryJson } from "@/lib/formfill/effective";

export const runtime = "nodejs"; // needs fs to read the template PDF + font

// GET — agent-side: the insurer's "הסכמה למסירת מידע ממשרד הרישוי" form, pre-filled
// from the claim and ready for the driver to sign. Generated on every request and
// never stored: it is a blank-to-sign, not a document of the case file — the signed
// copy is what gets uploaded as info_consent. Auth-gated; RLS scopes the read.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const [{ data: claim }, { data: tpRows }] = await Promise.all([
    supabase.from("claims").select("id, claim_type, policy_insurer, summary_json").eq("id", id).single(),
    supabase.from("third_parties").select("insurer").eq("claim_id", id),
  ]);
  if (!claim) return Response.json({ error: "claim not found" }, { status: 404 });

  const template = consentTemplateFor({
    claimType: claim.claim_type,
    policyInsurer: claim.policy_insurer,
    tpInsurer: tpRows?.[0]?.insurer ?? null,
  });
  if (!template) {
    return Response.json({ error: "no consent form mapped for this claim's insurer" }, { status: 404 });
  }

  const claimData = effectiveClaimData(claim.summary_json as ClaimSummaryJson);
  if (!claimData) {
    return Response.json(
      { error: "no collected data yet — the client hasn't submitted the form" },
      { status: 409 },
    );
  }

  const pdf = new Uint8Array(await fillConsentForm(template, claimData));
  return new Response(new Blob([pdf], { type: "application/pdf" }), {
    headers: { "content-disposition": `inline; filename="consent-form.pdf"` },
  });
}
