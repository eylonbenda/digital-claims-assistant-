// A new upload of a single-file type replaces the claim's current file of that
// type: the old rows are marked superseded (kept, restorable), never deleted, and
// their storage objects are not touched. Spec:
// docs/superpowers/specs/2026-11-30-compose-upload-replace-design.md
import type { SupabaseClient } from "@supabase/supabase-js";
import { reportError } from "@/lib/observability/report";
import { isSingleFileType } from "./agent-doc-types";

export type Replaced = { id: string; uploaded_at: string };

/**
 * Marks every other active row of `type` on the claim as replaced by `newId`.
 * Never throws: a failure is reported and the new file is simply added ([]).
 */
export async function supersedeOthers(
  svc: SupabaseClient,
  input: { claimId: string; type: string; newId: string; where: string },
): Promise<Replaced[]> {
  if (!isSingleFileType(input.type)) return [];
  try {
    const { data, error } = await svc
      .from("claim_documents")
      .update({ superseded_at: new Date().toISOString(), superseded_by: input.newId })
      .eq("claim_id", input.claimId)
      .eq("type", input.type)
      .is("superseded_at", null)
      .neq("id", input.newId)
      .select("id, uploaded_at");
    if (error) {
      await reportError(input.where, error, { claimId: input.claimId, step: "replace" });
      return [];
    }
    const replaced = (data ?? []) as Replaced[];
    if (replaced.length) {
      const { error: evErr } = await svc.from("claim_events").insert({
        claim_id: input.claimId,
        type: "document_replaced",
        payload_json: { type: input.type, new_id: input.newId, old_ids: replaced.map((r) => r.id) },
      });
      if (evErr) await reportError(input.where, evErr, { claimId: input.claimId, step: "replace event" });
    }
    return replaced;
  } catch (err) {
    await reportError(input.where, err, { claimId: input.claimId, step: "replace" });
    return [];
  }
}

/**
 * The files `replacerIds` had replaced come back into force: a misfiled upload that
 * is retyped away or deleted must not leave the real document hidden (call before a
 * delete — the foreign key clears superseded_by). Never throws; returns the ids restored.
 */
export async function restoreReplacedBy(
  svc: SupabaseClient,
  input: { claimId: string; replacerIds: string[]; where: string },
): Promise<string[]> {
  if (!input.replacerIds.length) return [];
  try {
    const { data, error } = await svc
      .from("claim_documents")
      .update({ superseded_at: null, superseded_by: null })
      .eq("claim_id", input.claimId)
      .in("superseded_by", input.replacerIds)
      .select("id, uploaded_at");
    if (error) {
      await reportError(input.where, error, { claimId: input.claimId, step: "restore replaced" });
      return [];
    }
    const ids = ((data ?? []) as Replaced[]).map((d) => d.id);
    if (ids.length) {
      const { error: evErr } = await svc.from("claim_events").insert({
        claim_id: input.claimId,
        type: "document_restored",
        payload_json: { ids, replacer_removed: input.replacerIds },
      });
      if (evErr) await reportError(input.where, evErr, { claimId: input.claimId, step: "restore event" });
    }
    return ids;
  } catch (err) {
    await reportError(input.where, err, { claimId: input.claimId, step: "restore replaced" });
    return [];
  }
}
