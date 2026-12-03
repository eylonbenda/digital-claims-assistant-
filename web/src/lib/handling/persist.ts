import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@/lib/observability/report";
import { runEngine } from "@/lib/tasks/runner";
import type { ClaimType } from "@/lib/tasks/types";
import type { HandlingPlan } from "./apply";
import { HANDLED_REDIRECTED } from "@/lib/email/pending";

export type HandlingClaim = {
  id: string;
  handling_status: string | null;
  checklist_state: Record<string, boolean> | null;
  claim_type: ClaimType;
  status: string;
  summary_json: unknown;
};

// Writes a validated handling plan (service client). Shared by the handling PATCH
// and the send-from-claim route. `emailId` must already be validated by the caller.
// `conflict` = the compare-and-set matched 0 rows (a concurrent transition won).
export async function applyHandlingPlan(
  svc: SupabaseClient,
  claim: HandlingClaim,
  plan: HandlingPlan,
  opts: { emailId: string | null; where?: string },
): Promise<{ ok: true; status: string } | { ok: false; conflict: true } | { ok: false; error: unknown }> {
  const id = claim.id;
  const emailId = opts.emailId;
  const where = opts.where ?? "/api/claims/[id]/handling";

  const update: Record<string, unknown> = { ...plan.update };
  if (plan.summaryPatch) {
    const summary = (claim.summary_json as Record<string, unknown> | null) ?? {};
    const prevHandling = (summary.handling as Record<string, unknown> | undefined) ?? {};
    update.summary_json = {
      ...summary,
      handling: { ...prevHandling, ...(plan.summaryPatch.handling as Record<string, unknown>) },
    };
  }
  if (plan.milestoneTick || plan.milestoneUntick) {
    const state = claim.checklist_state ?? {};
    update.checklist_state = {
      ...state,
      ...(plan.milestoneTick ? { [plan.milestoneTick]: true } : {}),
      ...(plan.milestoneUntick ? { [plan.milestoneUntick]: false } : {}),
    };
  }

  // Compare-and-set on the handling status we validated against (Review-Focus 1):
  // a concurrent transition makes this match 0 rows → conflict, never a blind overwrite.
  let q = svc.from("claims").update(update, { count: "exact" }).eq("id", id);
  q =
    claim.handling_status === null
      ? q.is("handling_status", null)
      : q.eq("handling_status", claim.handling_status);
  const { error, count } = await q;
  if (error) return { ok: false, error };
  if (!count) return { ok: false, conflict: true };

  await svc.from("claim_events").insert({
    claim_id: id,
    type: plan.event.type,
    payload_json: emailId ? { ...plan.event.payload, email_id: emailId } : plan.event.payload,
  });

  // The transition stands even if this fails (e.g. migration 015 not applied yet):
  // the worst case is an email that keeps asking for a status it already produced.
  if (emailId) {
    const { error: handledErr } = await svc
      .from("claim_emails")
      .update({
        handled_at: new Date().toISOString(),
        // A redirect clears the status, so the email records the move itself.
        handled_as:
          plan.event.type === "insurer_redirected" ? HANDLED_REDIRECTED : plan.update.handling_status,
      })
      .eq("id", emailId);
    if (handledErr) await reportError(where, handledErr, { claimId: id, step: "email_handled" });
  }

  // A reverted send leaves its follow-up task moot — close open ones so the
  // dashboard doesn't chase an insurer that never received the claim.
  if (plan.completeFollowUps) {
    await svc
      .from("tasks")
      .update({ status: "done", completed_at: new Date().toISOString() })
      .eq("claim_id", id)
      .neq("status", "done")
      .like("key", "follow\\_up\\_%");
  }

  // Each status has its own next step and date: swap the follow-up task for it.
  // Complete-then-insert, so the one-open-task-per-key index is never violated.
  if (plan.followUp) {
    const done = { status: "done", completed_at: new Date().toISOString() };
    await svc.from("tasks").update(done)
      .eq("claim_id", id).eq("key", plan.followUp.key).neq("status", "done");
    const { error: taskError } = await svc.from("tasks").insert({
      claim_id: id,
      key: plan.followUp.key,
      title: plan.followUp.title,
      track: claim.claim_type,
      due_at: plan.followUp.due_at,
      source: "template",
    });
    if (taskError && taskError.code !== "23505") {
      console.error("follow-up task failed:", plan.followUp.key, taskError);
    }
  }

  // A manually closed claim has nothing left to do: its engine tasks would
  // otherwise stay open forever (the engine never runs again on it).
  if (plan.completeTemplateTasks) {
    await svc
      .from("tasks")
      .update({ status: "done", completed_at: new Date().toISOString() })
      .eq("claim_id", id)
      .eq("source", "template")
      .neq("status", "done");
  }

  let status: string = claim.status;
  if (plan.update.status === "closed") status = "closed";
  const milestoneEvent = plan.milestoneTick
    ? { key: plan.milestoneTick, done: true }
    : plan.milestoneUntick
      ? { key: plan.milestoneUntick, done: false }
      : null;
  if (milestoneEvent) {
    const engine = await runEngine(id, { type: "milestone_ticked", ...milestoneEvent });
    if (engine) status = engine.status;
  }

  return { ok: true, status };
}
