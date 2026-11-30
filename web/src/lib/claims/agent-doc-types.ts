// The doc types an agent may upload from the cockpit. Shared by the documents
// route's server allowlist and the upload UI so the two cannot drift — the
// handling evidence gates are unsatisfiable if a required type is missing here
// (enforced by agent-doc-types.test.ts).
export const AGENT_DOC_TYPES: ReadonlySet<string> = new Set([
  "appraiser_report",
  "garage_invoice",
  "repair_receipt",
  "assessor_fee_invoice",
  "assessor_fee_receipt",
  "no_claim_confirmation",
  "loss_confirmation",
  "bank_details",
  "demand_form",
  "police_report",
  "insurance_history",
  "lien_release",
  "info_consent",
  "power_of_attorney",
  "vat_offset_confirmation",
  "keys",
  "id_card",
  "car_photo",
  "third_party_doc",
  "drivers_license",
  "vehicle_reg",
  "other",
  // Evidence docs gating handling transitions (migration 011)
  "payment_notice",
  "rejection_letter",
]);

// Types a claim holds one current file of: a newer upload replaces the old one
// (soft — superseded_at, migration 019; see lib/claims/replace.ts). Invoices,
// receipts, appraiser reports and payment notices stack (a supplementary report or
// a second partial payment sits beside the first); a licence has two sides; photos
// are many. Spec: docs/superpowers/specs/2026-11-30-compose-upload-replace-design.md
export const SINGLE_FILE_TYPES: ReadonlySet<string> = new Set([
  "vehicle_reg",
  "id_card",
  "bank_details",
  "no_claim_confirmation",
  "insurance_history",
  "lien_release",
  "info_consent",
  "power_of_attorney",
  "vat_offset_confirmation",
  "police_report",
  "loss_confirmation",
]);

export const isSingleFileType = (type: string): boolean => SINGLE_FILE_TYPES.has(type);
