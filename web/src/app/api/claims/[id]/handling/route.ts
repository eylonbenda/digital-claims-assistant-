import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { applyHandlingPlan } from "@/lib/handling/persist";
import { planHandlingUpdate } from "@/lib/handling/apply";
import { serverError } from "@/lib/observability/report";
import type { ClaimType } from "@/lib/tasks/types";
import { activeDocuments } from "@/lib/claims/active-documents";

// PATCH /api/claims/[id]/handling
// Body: { to: HandlingStatus, note?, lawyer?, email_id? } | { close: { reason, note? } }
//     | { revert: true } | { redirect: { insurer }, note? } — wrong insurer, resend to another
// email_id: the inbound email this transition answers — it is marked handled.
// Evidence-gated handling transitions (spec: docs/superpowers/specs/2026-10-21-claim-handling-design.md).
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
  if (
    !body ||
    (typeof body.to !== "string" &&
      typeof body.close !== "object" &&
      body.revert !== true &&
      typeof body.redirect?.insurer !== "string")
  ) {
    return Response.json(
      { error: "to (string), close (object), revert (true) or redirect ({ insurer }) required" },
      { status: 400 },
    );
  }

  // RLS probe: auth-scoped select returns null if the agent doesn't own this claim.
  const { data: claim } = await supabase
    .from("claims")
    .select("id, handling_status, checklist_state, claim_type, status, summary_json, policy_insurer, at_fault_insurer")
    .eq("id", id)
    .single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  const svc = createServiceClient();
  const { data: docs } = await activeDocuments(svc
    .from("claim_documents")
    .select("type"))
    .eq("claim_id", id);

  const plan = planHandlingUpdate({
    to: body.to,
    close: body.close,
    revert: body.revert === true,
    redirect: typeof body.redirect?.insurer === "string" ? { insurer: body.redirect.insurer } : undefined,
    note: typeof body.note === "string" ? body.note : undefined,
    lawyer: body.lawyer,
    // Applied from an AI email proposal (spec 2026-12-02): recorded for the acceptance rate.
    proposal:
      body.proposal && typeof body.proposal.email_id === "string" && typeof body.proposal.edited === "boolean"
        ? { emailId: body.proposal.email_id, edited: body.proposal.edited }
        : undefined,
    current: {
      handling_status: (claim.handling_status as string | null) ?? null,
      checklist_state: (claim.checklist_state as Record<string, boolean> | null) ?? {},
      claim_type: claim.claim_type as ClaimType,
      status: claim.status as string,
      policy_insurer: (claim.policy_insurer as string | null) ?? null,
      at_fault_insurer: (claim.at_fault_insurer as string | null) ?? null,
    },
    docs: (docs ?? []).map((d) => ({ type: d.type as string })),
    now: new Date(),
  });
  if ("error" in plan) return Response.json({ error: plan.error }, { status: 400 });

  // The email this transition answers, if any — only one filed on this claim counts.
  let emailId: string | null = null;
  if (typeof body.email_id === "string" && (plan.event.type === "handling_changed" || plan.event.type === "insurer_redirected")) {
    const { data: email } = await supabase
      .from("claim_emails").select("id").eq("id", body.email_id).eq("claim_id", id).maybeSingle();
    emailId = (email?.id as string | undefined) ?? null;
  }

  const result = await applyHandlingPlan(
    svc,
    {
      id,
      handling_status: (claim.handling_status as string | null) ?? null,
      checklist_state: (claim.checklist_state as Record<string, boolean> | null) ?? null,
      claim_type: claim.claim_type as ClaimType,
      status: claim.status as string,
      summary_json: claim.summary_json,
    },
    plan,
    { emailId },
  );
  if (!result.ok) {
    if ("conflict" in result) {
      return Response.json(
        { error: "הסטטוס השתנה בינתיים — רעננו ונסו שוב" },
        { status: 409 },
      );
    }
    return serverError("/api/claims/[id]/handling", result.error, { claimId: id });
  }
  const status = result.status;

  return Response.json({
    ok: true,
    handling_status:
      "handling_status" in plan.update ? plan.update.handling_status : claim.handling_status,
    status,
  });
}
