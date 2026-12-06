import type { SupabaseClient } from "@supabase/supabase-js";
import { CLAIMS_MODEL } from "@/lib/anthropic";
import { proposeForEmail } from "@/lib/ai/email-proposal";
import { effectiveHandling } from "@/lib/handling/effective";
import type { HandlingStatus } from "@/lib/handling/types";
import { reportError } from "@/lib/observability/report";
import type { ClaimType } from "@/lib/tasks/types";
import { loadClaimEmails } from "./load";
import { emailTargets, isPendingEmail, type PendingClaim } from "./pending";
import {
  EV_EMAIL_ANALYZED,
  PROPOSABLE,
  type ProposalEmail,
  type ProposalEvent,
  type ProposalPayload,
} from "./proposal";

// Runs the insurer-email analysis for one stored email and records the proposal
// as a claim event. Called from after() — never throws, never touches the claim.
// Spec: docs/superpowers/specs/2026-12-02-insurer-email-analysis-design.md

/** Off by default; production stays off until the privacy notice names the AI sub-processor. */
export function insurerEmailAiEnabled(): boolean {
  return process.env.INSURER_EMAIL_AI === "1";
}

/** Should this email be analyzed now, and from which status? Pure. */
export function proposalPlan(
  email: ProposalEmail,
  claim: PendingClaim & { claimType: string },
  events: ProposalEvent[],
): { from: HandlingStatus; allowed: HandlingStatus[] } | null {
  const from = claim.handlingEffective;
  if (!from || !isPendingEmail(email, claim)) return null;
  const allowed = emailTargets(from).filter((s) => PROPOSABLE.includes(s));
  if (allowed.length === 0) return null;
  const done = events.some((ev) => {
    if (ev.type !== EV_EMAIL_ANALYZED) return false;
    const p = ev.payload_json as Partial<ProposalPayload> | null;
    return p?.email_id === email.id && p.from_status === from;
  });
  return done ? null : { from, allowed };
}

export async function runEmailProposal(
  svc: SupabaseClient,
  args: { claimId: string; emailId: string },
  deps: { propose?: typeof proposeForEmail } = {},
): Promise<void> {
  if (!insurerEmailAiEnabled()) return;
  const { claimId, emailId } = args;
  try {
    const { data: claim, error: claimErr } = await svc
      .from("claims")
      .select("handling_status, checklist_state, claim_type, status")
      .eq("id", claimId)
      .maybeSingle();
    if (claimErr) throw claimErr;
    if (!claim) return;

    const emails = await loadClaimEmails(svc, claimId);
    const email = emails?.find((e) => e.id === emailId);
    if (!email) return;

    const { data: events, error: evErr } = await svc
      .from("claim_events")
      .select("type, created_at, payload_json")
      .eq("claim_id", claimId)
      .eq("type", EV_EMAIL_ANALYZED);
    if (evErr) throw evErr;

    const pending = {
      handlingEffective: effectiveHandling(claim.handling_status, claim.checklist_state, claim.claim_type as ClaimType),
      closed: claim.status === "closed",
      claimType: claim.claim_type as string,
    };
    const plan = proposalPlan(email, pending, (events ?? []) as ProposalEvent[]);
    if (!plan) return;

    const proposal = await (deps.propose ?? proposeForEmail)({
      subject: email.subject,
      body: email.text_body,
      attachmentNames: email.attachments.map((a) => a.filename),
      claimType: pending.claimType,
      current: plan.from,
      allowed: plan.allowed,
    });
    if (!proposal) return;

    const payload: ProposalPayload = { email_id: emailId, from_status: plan.from, model: CLAIMS_MODEL, proposal };
    const { error } = await svc.from("claim_events").insert({ claim_id: claimId, type: EV_EMAIL_ANALYZED, payload_json: payload });
    if (error) throw error;
  } catch (err) {
    await reportError("runEmailProposal", err, { claimId, emailId });
  }
}
