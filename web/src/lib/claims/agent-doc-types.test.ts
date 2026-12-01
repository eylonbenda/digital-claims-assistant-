import { describe, expect, test } from "vitest";
import { AGENT_DOC_TYPES, SINGLE_FILE_TYPES, isSingleFileType } from "./agent-doc-types";
import { requirementFor } from "@/lib/handling/transitions";
import { HANDLING_STATUSES } from "@/lib/handling/types";

describe("AGENT_DOC_TYPES", () => {
  test("every evidence doc the handling gates require is uploadable by the agent", () => {
    for (const s of HANDLING_STATUSES) {
      const doc = requirementFor(s).evidenceDoc;
      if (doc) expect(AGENT_DOC_TYPES.has(doc)).toBe(true);
    }
  });
  test("the pre-existing agent types are still present", () => {
    for (const t of ["appraiser_report", "garage_invoice", "demand_form", "other"]) {
      expect(AGENT_DOC_TYPES.has(t)).toBe(true);
    }
  });
});

describe("SINGLE_FILE_TYPES", () => {
  test("is exactly the spec list", () => {
    expect([...SINGLE_FILE_TYPES].sort()).toEqual(
      [
        "vehicle_reg", "id_card", "bank_details", "no_claim_confirmation", "insurance_history", "lien_release",
        "info_consent", "power_of_attorney", "vat_offset_confirmation", "police_report", "loss_confirmation",
      ].sort(),
    );
  });

  test("multi-file and stackable types are not single-file", () => {
    for (const t of ["drivers_license", "car_photo", "other", "appraiser_report", "garage_invoice", "payment_notice"]) {
      expect(isSingleFileType(t), t).toBe(false);
    }
  });

  test("every single-file type is uploadable by the agent", () => {
    for (const t of SINGLE_FILE_TYPES) expect(AGENT_DOC_TYPES.has(t), t).toBe(true);
  });
});
