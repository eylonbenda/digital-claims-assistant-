import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { ASSETS } from "./engine";
import { consentFields, consentFormReady, consentInsurerKey, consentTemplateFor, consentTemplates, fillConsentForm } from "./consent";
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
    expect(consentTemplateFor({ claimType: "own_policy", policyInsurer: "phoenix" })).toBeNull();
    expect(consentTemplateFor({ claimType: "own_policy", policyInsurer: "migdal" })).toBe(consentTemplates.migdal);
  });
});

describe("consentFormReady", () => {
  const claim = { claimType: "own_policy", policyInsurer: "migdal" };
  it("needs both a mapped form and data to fill it with", () => {
    expect(consentFormReady(claim, { form_data: { insured: INSURED } })).toBe(true);
    // No wizard submission (a claim opened and advanced by hand): the route would 404/409.
    expect(consentFormReady(claim, null)).toBe(false);
    expect(consentFormReady(claim, {})).toBe(false);
    expect(consentFormReady({ ...claim, policyInsurer: "phoenix" }, { form_data: { insured: INSURED } })).toBe(false);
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
      signature: "",
    });
  });

  it("signs with the policyholder's name only when they drove and signed the wizard declaration", () => {
    const signed = { data_consent: true, signatory_name: "דנה כהן" };
    expect(consentFields({ insured: INSURED, declarations: signed }, "2026-12-02").signature).toBe("דנה כהן");
    expect(consentFields({ insured: INSURED, declarations: { data_consent: false } }, "2026-12-02").signature).toBe("");
    const other: ClaimData = { insured: INSURED, declarations: signed, driver: { first_name: "יואב", last_name: "לוי", id_number: "987654321" } };
    expect(consentFields(other, "2026-12-02").signature).toBe("");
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
  it("fills every mapped insurer's form without changing its page count", async () => {
    const data: ClaimData = {
      insured: INSURED,
      vehicle: { plate: "12-345-67" },
      driver: { first_name: "דנה", last_name: "כהן", id_number: "123456782", license_number: "7654321" },
      accident: { date: "2026-11-29" },
      declarations: { data_consent: true, signatory_name: "דנה כהן" },
    };
    for (const [key, template] of Object.entries(consentTemplates)) {
      const pdf = await fillConsentForm(template!, data, "2026-12-02");
      const blank = await PDFDocument.load(readFileSync(path.join(ASSETS, template!.srcFile)));
      expect((await PDFDocument.load(pdf)).getPageCount(), key).toBe(blank.getPageCount());
      // Render check: CONSENT_OUT_DIR=<dir> npx vitest run consent — then view the PDF.
      if (process.env.CONSENT_OUT_DIR) writeFileSync(`${process.env.CONSENT_OUT_DIR}/consent-${key}.pdf`, pdf);
    }
  });
});
