import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { consentFields, consentInsurerKey, consentTemplateFor, consentTemplates, fillConsentForm } from "./consent";
import type { ClaimData } from "./types";

const INSURED = { first_name: "דנה", last_name: "כהן", id_number: "123456782", street: "הרצל", house_no: "12", city: "חיפה" };

describe("consentInsurerKey", () => {
  it("uses the client's own insurer outside the third-party tracks", () => {
    expect(consentInsurerKey({ claimType: "own_policy", policyInsurer: "migdal", tpInsurer: "הראל" })).toBe("migdal");
    expect(consentInsurerKey({ claimType: "unknown", policyInsurer: "migdal" })).toBe("migdal");
    expect(consentInsurerKey({ claimType: "own_policy", policyInsurer: null })).toBeNull();
  });

  it("uses the other side's insurer on a third-party track, by label or key", () => {
    expect(consentInsurerKey({ claimType: "third_party_report", policyInsurer: "harel", tpInsurer: "מגדל" })).toBe("migdal");
    expect(consentInsurerKey({ claimType: "third_party_settlement", policyInsurer: "harel", tpInsurer: "migdal" })).toBe("migdal");
    expect(consentInsurerKey({ claimType: "third_party_report", policyInsurer: "migdal", tpInsurer: "לא ידוע" })).toBeNull();
    expect(consentInsurerKey({ claimType: "third_party_report", policyInsurer: "migdal" })).toBeNull();
  });

  it("has no template for an insurer that is not mapped yet", () => {
    expect(consentTemplateFor({ claimType: "own_policy", policyInsurer: "harel" })).toBeNull();
    expect(consentTemplateFor({ claimType: "own_policy", policyInsurer: "migdal" })).toBe(consentTemplates.migdal);
  });
});

describe("consentFields", () => {
  it("fills the policyholder, with their address, when they drove", () => {
    const data: ClaimData = { insured: INSURED, driver: { first_name: "דנה", last_name: "כהן", id_number: "123456782" } };
    expect(consentFields(data, "2026-12-02")).toEqual({
      date: "02/12/2026",
      driver_name: "דנה כהן",
      driver_id: "123456782",
      driver_address: "הרצל 12, חיפה",
    });
  });

  it("fills another driver without borrowing the policyholder's address", () => {
    const data: ClaimData = { insured: INSURED, driver: { first_name: "יואב", last_name: "לוי", id_number: "987654321" } };
    expect(consentFields(data, "2026-12-02")).toMatchObject({ driver_name: "יואב לוי", driver_id: "987654321", driver_address: "" });
  });

  it("falls back to the policyholder when nobody drove (parked car)", () => {
    expect(consentFields({ insured: INSURED }, "2026-12-02")).toMatchObject({
      driver_name: "דנה כהן",
      driver_id: "123456782",
      driver_address: "הרצל 12, חיפה",
    });
  });
});

describe("fillConsentForm", () => {
  it("produces a one-page PDF for every mapped insurer", async () => {
    const data: ClaimData = { insured: INSURED, vehicle: { plate: "12-345-67" } };
    for (const [key, template] of Object.entries(consentTemplates)) {
      const pdf = await fillConsentForm(template!, data, "2026-12-02");
      expect((await PDFDocument.load(pdf)).getPageCount(), key).toBe(1);
      // Render check: CONSENT_OUT_DIR=<dir> npx vitest run consent — then view the PDF.
      if (process.env.CONSENT_OUT_DIR) writeFileSync(`${process.env.CONSENT_OUT_DIR}/consent-${key}.pdf`, pdf);
    }
  });
});
