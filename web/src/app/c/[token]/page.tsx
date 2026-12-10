import CollectionWizard from "@/components/collection/CollectionWizard";
import FollowupUpload from "@/components/collection/FollowupUpload";
import { createServiceClient } from "@/lib/supabase/service";
import { claimFlags, satisfiedDocTypes } from "@/lib/claims/checklist";
import { consentFormReady } from "@/lib/formfill/consent";
import type { ClaimSummaryJson } from "@/lib/formfill/effective";
import { followupFields } from "@/lib/collection/followup-fields";
import { activeDocuments } from "@/lib/claims/active-documents";
import { formatPlate } from "@/lib/intake/intake";

// The claim was submitted, but the client can still add documents until it's closed.
const SUBMITTED_STATUSES = new Set([
  "submitted",
  "classified",
  "form_generated",
  "checklist_active",
]);

export default async function CollectPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  // No Supabase configured → demo/dev mode: render wizard without token validation.
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return <CollectionWizard token={token} />;
  }

  const svc = createServiceClient();
  const { data: claim } = await svc
    .from("claims")
    // agents(name) is the business handling this claim — an insurance agent or a
    // garage. Embedded via the claims.agent_id FK so the client screens can name
    // the real recipient instead of assuming "הסוכן".
    .select("id, status, client_name, client_phone, summary_json, checklist_state, claim_type, policy_insurer, created_at, theft, lien, business_use, policy_activated, garage_network_rider, no_repair, agents(name)")
    .eq("access_token", token)
    .single();

  if (!claim) {
    return (
      <div className="mx-auto max-w-md p-10 text-center">
        <div className="text-5xl">❌</div>
        <h1 className="mt-4 text-xl font-bold text-zinc-900">קישור לא תקף</h1>
        <p className="mt-2 text-zinc-500">הקישור שגוי, פג תוקפו, או כבר נעשה בו שימוש.</p>
      </div>
    );
  }

  // The business handling this claim — an insurance agent or a garage. PostgREST
  // returns an embedded to-one as an object, but an undetected relationship comes
  // back as an array; accept both. A blank name counts as absent so the copy falls
  // back to neutral wording rather than rendering "ל ".
  const agentRel = (claim as { agents?: { name?: string | null } | { name?: string | null }[] })
    .agents;
  const rawName = Array.isArray(agentRel) ? agentRel[0]?.name : agentRel?.name;
  const handlerName = rawName?.trim() ? rawName.trim() : null;

  if (claim.status === "closed") {
    return (
      <div className="mx-auto max-w-md p-10 text-center">
        <div className="text-5xl">✅</div>
        <h1 className="mt-4 text-2xl font-bold text-zinc-900">התביעה טופלה</h1>
        <p className="mt-2 text-zinc-500">תודה! הטיפול בתביעה זו הושלם.</p>
      </div>
    );
  }

  if (SUBMITTED_STATUSES.has(claim.status)) {
    // Already submitted — let the client add documents they didn't include the first time.
    const { data: existing } = await activeDocuments(svc
      .from("claim_documents")
      .select("type"))
      .eq("claim_id", claim.id);
    const existingCounts: Record<string, number> = {};
    for (const d of existing ?? []) {
      existingCounts[d.type] = (existingCounts[d.type] ?? 0) + 1;
    }
    const flags = claimFlags(claim);
    // Offer the pre-filled consent form only when the claim asks for it and this
    // insurer's form can be filled (consentFormReady) — the same conditions the download route enforces.
    let consentFormUrl: string | null = null;
    if (flags.licence_one_side) {
      const { data: tpRows } = await svc.from("third_parties").select("insurer").eq("claim_id", claim.id);
      const ready = consentFormReady(
        {
          claimType: claim.claim_type,
          policyInsurer: claim.policy_insurer,
          tpInsurer: tpRows?.[0]?.insurer ?? null,
        },
        claim.summary_json as ClaimSummaryJson,
      );
      if (ready) consentFormUrl = `/api/claims/consent-form/${token}`;
    }
    return (
      <FollowupUpload
        token={token}
        existingCounts={existingCounts}
        handlerName={handlerName}
        consentFormUrl={consentFormUrl}
        fields={followupFields(
          claim.claim_type,
          flags,
          satisfiedDocTypes(existing ?? [], claim.created_at, flags.licence_one_side),
          claim.created_at,
        )}
      />
    );
  }

  // The agent already typed the client's name and phone when creating the claim —
  // don't make a post-accident client retype them. Naive first/rest name split;
  // both fields stay editable in the wizard.
  const [firstName, ...restName] = (claim.client_name ?? "").trim().split(/\s+/);
  const insuredPrefill = {
    ...(firstName ? { first_name: firstName } : {}),
    ...(restName.length ? { last_name: restName.join(" ") } : {}),
    ...(claim.client_phone ? { mobile: claim.client_phone } : {}),
  };
  // A car the workshop photographed carries the plate it typed (migration 023) —
  // read on its own and best-effort, so a database without 023 just skips it.
  const { data: plateRow } = await svc.from("claims").select("plate").eq("id", claim.id).maybeSingle();
  const workshopPlate = typeof plateRow?.plate === "string" && plateRow.plate ? formatPlate(plateRow.plate) : null;
  const prefill =
    Object.keys(insuredPrefill).length || workshopPlate
      ? {
          ...(Object.keys(insuredPrefill).length ? { insured: insuredPrefill } : {}),
          ...(workshopPlate ? { vehicle: { plate: workshopPlate } } : {}),
        }
      : undefined;

  // Server-synced wizard draft (summary_json.draft) — cross-device resume. The
  // wizard prefers its own localStorage save and falls back to this.
  const serverDraft = (claim.summary_json as { draft?: unknown } | null)?.draft;

  return (
    <CollectionWizard
      token={token}
      prefill={prefill}
      serverDraft={serverDraft}
      handlerName={handlerName}
    />
  );
}
