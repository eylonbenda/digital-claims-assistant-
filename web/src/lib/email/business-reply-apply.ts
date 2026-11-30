// Moves a docs_requested claim to "sent" when the clerk's own-mailbox reply carried
// the completions to the insurer. Same write path as PATCH /handling and the
// in-system send. Spec: docs/superpowers/specs/2026-11-30-business-reply-completions-design.md
import type { SupabaseClient } from "@supabase/supabase-js";
import { planHandlingUpdate } from "@/lib/handling/apply";
import { effectiveHandling } from "@/lib/handling/effective";
import { applyHandlingPlan } from "@/lib/handling/persist";
import type { ClaimType } from "@/lib/tasks/types";
import { completionsFromBusinessReply } from "./business-reply";
import { allowedRecipients } from "./compose-send";
import { loadClaimEmails, type EmailRow } from "./load";

const WHERE = "/api/inbound/email";

/** The claim's insurer addresses: those on its mail, and the submission's confirmed recipients. */
export async function loadAllowedRecipients(
  client: SupabaseClient,
  claimId: string,
  emails: EmailRow[],
): Promise<Set<string>> {
  const { data } = await client
    .from("claim_events")
    .select("payload_json")
    .eq("claim_id", claimId)
    .eq("type", "submission_confirmed");
  const confirmed = (data ?? []).flatMap((r: { payload_json: unknown }) => {
    const rec = (r.payload_json as { recipient?: unknown } | null)?.recipient;
    return typeof rec === "string" ? [rec] : [];
  });
  return allowedRecipients(emails, confirmed);
}

/**
 * "applied" — the claim is now sent; "skipped" — the reply does not qualify;
 * "conflict" — another transition won the race. A write error throws, for the
 * caller to report.
 */
export async function markCompletionsFromBusinessReply(
  svc: SupabaseClient,
  ids: { claimId: string; emailId: string },
  now: Date = new Date(),
): Promise<"applied" | "skipped" | "conflict"> {
  const { data: claim } = await svc
    .from("claims")
    .select("id, handling_status, checklist_state, claim_type, status, summary_json")
    .eq("id", ids.claimId)
    .maybeSingle();
  if (!claim) return "skipped";

  const emails = await loadClaimEmails(svc, ids.claimId);
  const email = emails?.find((e) => e.id === ids.emailId);
  if (!emails || !email) return "skipped";

  const checklist = (claim.checklist_state as Record<string, boolean> | null) ?? null;
  const claimType = claim.claim_type as ClaimType;
  const handlingStatus = (claim.handling_status as string | null) ?? null;
  const effective = effectiveHandling(handlingStatus, checklist, claimType);
  const allowed = await loadAllowedRecipients(svc, ids.claimId, emails);
  if (!completionsFromBusinessReply({ email, effective, allowed })) return "skipped";

  const { data: docs } = await svc.from("claim_documents").select("type").eq("claim_id", ids.claimId);
  const plan = planHandlingUpdate({
    to: "sent",
    current: { handling_status: handlingStatus, checklist_state: checklist, claim_type: claimType, status: claim.status as string },
    docs: (docs ?? []).map((d: { type: string }) => ({ type: d.type })),
    now,
  });
  if ("error" in plan) return "skipped";

  const result = await applyHandlingPlan(
    svc,
    {
      id: claim.id as string,
      handling_status: handlingStatus,
      checklist_state: checklist,
      claim_type: claimType,
      status: claim.status as string,
      summary_json: claim.summary_json,
    },
    plan,
    { emailId: ids.emailId, where: WHERE },
  );
  if (result.ok) return "applied";
  if ("conflict" in result) return "conflict";
  throw result.error instanceof Error ? result.error : new Error(String(result.error));
}
