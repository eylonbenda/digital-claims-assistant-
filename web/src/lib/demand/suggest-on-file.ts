import type { SupabaseClient } from "@supabase/supabase-js";
import { extractAppraiserAmounts, extractAssessorFee } from "@/lib/ai/extract-appraiser-amounts";
import type { SniffKind } from "@/lib/files/sniff";
import { reportError } from "@/lib/observability/report";
import { runEngine } from "@/lib/tasks/runner";
import {
  APPRAISER_REPORT,
  ASSESSOR_FEE_INVOICE,
  EV_EXTRACTED,
  isSourceDocType,
  type SourceDocType,
} from "./appraiser-suggestion";
import { DEMAND_TRACK } from "./inputs";
import { activeDocuments } from "@/lib/claims/active-documents";

type Figures = { verified: boolean } & Record<string, number | boolean | null>;

const READERS: Record<SourceDocType, (bytes: Uint8Array, kind: SniffKind) => Promise<Figures | null>> = {
  [APPRAISER_REPORT]: extractAppraiserAmounts,
  [ASSESSOR_FEE_INVOICE]: extractAssessorFee,
};

/** Only a demand claim has damages lines for the figures to land in. */
export function wantsDocAmounts(docType: string, claimType: unknown): docType is SourceDocType {
  return isSourceDocType(docType) && claimType === DEMAND_TRACK;
}

// Reads the figures off a just-filed appraiser report or fee invoice and records
// them as a suggestion for the clerk. Nothing is written to the claim's damages here.
// A report that holds the fee invoice too is also filed as the fee invoice.
// Never throws: the upload or re-file that calls this has already succeeded.
export async function recordDocAmounts(
  svc: SupabaseClient,
  claimId: string,
  documentId: string,
  docType: SourceDocType,
  bytes: Uint8Array,
  kind: SniffKind,
): Promise<void> {
  const figures = await READERS[docType](bytes, kind);
  if (!figures) return;
  const { error } = await svc.from("claim_events").insert({
    claim_id: claimId,
    type: EV_EXTRACTED,
    payload_json: { document_id: documentId, doc_type: docType, ...figures },
  });
  if (error) await reportError("recordDocAmounts", error, { claimId, step: "event" });

  if (docType === APPRAISER_REPORT && figures.fee_invoice_included === true) {
    await fileBundledFeeInvoice(svc, claimId, documentId);
  }
}

// Files the report's file a second time, as the fee invoice: a second row on the
// same storage_path, so the checklist item closes everywhere it is computed. The
// report's row stays the file's original (lib/claims/shared-files.ts) — deleting
// this one never deletes the file. Idempotent per file.
// Spec: docs/superpowers/specs/2026-11-28-fee-invoice-inside-report-design.md
async function fileBundledFeeInvoice(svc: SupabaseClient, claimId: string, reportId: string): Promise<void> {
  const step = (s: string) => ({ claimId, step: s });
  const { data: source, error: srcErr } = await activeDocuments(svc
    .from("claim_documents")
    .select("storage_path, mime"))
    .eq("id", reportId)
    .eq("claim_id", claimId)
    .maybeSingle();
  if (srcErr) return void (await reportError("fileBundledFeeInvoice", srcErr, step("source")));
  if (!source) return;

  const { data: existing, error: exErr } = await activeDocuments(svc
    .from("claim_documents")
    .select("id"))
    .eq("claim_id", claimId)
    .eq("storage_path", source.storage_path)
    .eq("type", ASSESSOR_FEE_INVOICE)
    .limit(1);
  if (exErr) return void (await reportError("fileBundledFeeInvoice", exErr, step("existing")));
  if (existing?.length) return;

  const { data: row, error: insErr } = await svc
    .from("claim_documents")
    .insert({ claim_id: claimId, type: ASSESSOR_FEE_INVOICE, storage_path: source.storage_path, mime: source.mime })
    .select("id")
    .single();
  if (insErr) return void (await reportError("fileBundledFeeInvoice", insErr, step("insert")));

  const { error: evErr } = await svc.from("claim_events").insert({
    claim_id: claimId,
    type: "document_bundled",
    payload_json: { document_id: row.id, source_document_id: reportId, type: ASSESSOR_FEE_INVOICE },
  });
  if (evErr) await reportError("fileBundledFeeInvoice", evErr, step("event"));

  await runEngine(claimId, { type: "doc_uploaded", docType: ASSESSOR_FEE_INVOICE });
}
