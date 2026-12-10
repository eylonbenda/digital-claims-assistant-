import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { reportError } from "@/lib/observability/report";
import { FORM_KIND } from "@/lib/forms/kinds";
import { templates, fillForm, type InsurerKey } from "./index";
import type { ClaimData } from "./types";

const BUCKET = "claim-docs";
const WHERE = "lib/formfill/store";

// Stores a filled accident notice as the claim's one copy for that insurer. The new copy is
// uploaded and recorded before the prior ones are removed, so a failed upload never leaves
// the case file without its form. Throws on upload/insert failure; cleanup is best-effort.
export async function storeAccidentNotice(
  svc: SupabaseClient,
  claimId: string,
  insurer: string,
  pdf: Uint8Array,
): Promise<void> {
  const path = `${claimId}/forms/${insurer}-${Date.now()}.pdf`;
  const { error: upErr } = await svc.storage
    .from(BUCKET)
    .upload(path, pdf, { contentType: "application/pdf", upsert: false });
  if (upErr) throw upErr;
  const { data: inserted, error: insErr } = await svc
    .from("generated_forms")
    .insert({ claim_id: claimId, kind: FORM_KIND.accidentNotice, insurer, storage_path: path })
    .select("id")
    .single();
  if (insErr) {
    await svc.storage.from(BUCKET).remove([path]);
    throw insErr;
  }

  const { data: prior, error: readErr } = await svc
    .from("generated_forms")
    .select("id, storage_path")
    .eq("claim_id", claimId)
    .eq("insurer", insurer)
    .eq("kind", FORM_KIND.accidentNotice)
    .neq("id", inserted.id);
  if (readErr) {
    await reportError(WHERE, readErr, { claimId, insurer, step: "read prior forms" });
    return;
  }
  if (prior?.length) {
    const { error: rmErr } = await svc.storage.from(BUCKET).remove(prior.map((p) => p.storage_path));
    if (rmErr) await reportError(WHERE, rmErr, { claimId, insurer, step: "remove prior objects" });
    const { error: delErr } = await svc.from("generated_forms").delete().in("id", prior.map((p) => p.id));
    if (delErr) await reportError(WHERE, delErr, { claimId, insurer, step: "delete prior rows" });
  }
}

// After the agent edits the form fields, refill every accident notice already in the case
// file from the edited data, so the stored PDF is never older than the saved fields.
// Only insurers that already have a stored form: an edit never creates a form nobody asked
// for. Service role — callers must have checked ownership. Never throws; returns the
// insurers whose form was refilled.
export async function refreshStoredAccidentNotices(claimId: string, data: ClaimData): Promise<string[]> {
  const refreshed: string[] = [];
  try {
    const svc = createServiceClient();
    const { data: rows, error } = await svc
      .from("generated_forms")
      .select("insurer")
      .eq("claim_id", claimId)
      .eq("kind", FORM_KIND.accidentNotice);
    if (error) throw error;
    const insurers = [...new Set((rows ?? []).map((r) => r.insurer as string | null))].filter(
      (i): i is InsurerKey => !!i && i in templates,
    );
    for (const insurer of insurers) {
      try {
        const pdf = new Uint8Array(await fillForm(templates[insurer], data));
        await storeAccidentNotice(svc, claimId, insurer, pdf);
        refreshed.push(insurer);
      } catch (e) {
        await reportError(WHERE, e, { claimId, insurer, step: "refill" });
      }
    }
  } catch (e) {
    await reportError(WHERE, e, { claimId, step: "list stored forms" }).catch(() => {});
  }
  return refreshed;
}
