// "הסכמה למסירת מידע ממשרד הרישוי" — the consent form that stands in for the missing
// side of a one-sided driving licence (see ClaimFlags.licence_one_side). Each insurer
// has its own flat PDF; they are filled with the same text-overlay engine as the
// accident notice, from the same canonical ClaimData.
//
// Only the DRIVER's consent is filled: that is the section the licence case needs.
// The vehicle-owner section and the bank details stay blank — the registered owner is
// not necessarily the policyholder, and the bank block is for theft / total loss only.
// Signature: the driver's typed name, the same convention as the accident notice's
// declaration — but only when the driver IS the policyholder who signed that
// declaration in the wizard. Another driver never touched the wizard, so their form
// comes out ready to sign by hand (see consentFields).
import { fillForm, type Template } from "./engine";
import type { ClaimData } from "./types";
import { INSURERS } from "@/lib/collection/claim-state";
import { toILDate } from "@/lib/dates";
import { effectiveClaimData, type ClaimSummaryJson } from "./effective";

// Coordinates from .pdfwork/coords.mjs on the source PDF (A4, 595x842, origin
// bottom-left). Source forms: docs/accidentStatementPdf/consent/.
const migdal: Template = {
  insurer: "מגדל",
  srcFile: "consent-migdal.pdf", // טופס 960
  fields: [
    // "הרשום כבעל הרכב שמספרו ____" — identifies the car; printed inside the owner
    // paragraph, which is otherwise left for the owner to complete.
    { key: "vehicle.plate", right: 424, y: 655 },
    // כתב התחייבות והסכמה למסירת מידע על הנהג
    { key: "consent.driver_address", right: 514, y: 508, size: 9 },
    { key: "consent.date", right: 537, y: 459, size: 9 },
    { key: "consent.driver_name", right: 402, y: 459 },
    { key: "consent.driver_id", right: 265, y: 459 },
    { key: "consent.signature", right: 132, y: 459 },
  ],
};

// Insurer key (as in formfill/templates) → consent template. An insurer missing here
// simply has no pre-filled form: the office sends the blank one by hand, as before.
// The single-purpose driver forms below also ask for the licence number and the
// accident date; both come straight from ClaimData when the claim has them.

// AIG — "טופס הסכמת נהג" (rounded input boxes).
const aig: Template = {
  insurer: "AIG",
  srcFile: "consent-aig.pdf",
  fields: [
    { key: "consent.date", right: 113, y: 733, size: 9 }, // header date
    { key: "consent.date", right: 511, y: 578, size: 9 },
    { key: "consent.driver_name", right: 383, y: 578 },
    { key: "consent.driver_id", right: 240, y: 578 },
    { key: "vehicle.plate", right: 511, y: 548 },
    { key: "consent.driver_address", right: 347, y: 548, size: 9 },
    { key: "driver.license_number", right: 474, y: 518 },
    { key: "accident.date", right: 293, y: 518 },
    { key: "consent.signature", right: 511, y: 457 },
  ],
};

// הראל — "הסכמה למסירת מידע על נהג" (dotted lines). Name and signature share one
// line: the name sits by the label, the signature further along the same line.
const harel: Template = {
  insurer: "הראל",
  srcFile: "consent-harel.pdf",
  fields: [
    { key: "consent.date", right: 136, y: 728, size: 9 }, // header date
    { key: "consent.driver_id", right: 492, y: 458 },
    { key: "vehicle.plate", right: 254, y: 458 },
    { key: "consent.driver_address", right: 506, y: 420, size: 9 },
    { key: "driver.license_number", right: 221, y: 420 },
    { key: "consent.date", right: 532, y: 384, size: 9 },
    { key: "consent.driver_name", right: 232, y: 384 },
    { key: "consent.signature", right: 120, y: 384 },
  ],
};

// שלמה — "נספח ד' — נוסח הסכמת הנהג" (underscore blanks, labels beneath).
const shlomo: Template = {
  insurer: "שלמה",
  srcFile: "consent-shlomo.pdf",
  fields: [
    { key: "consent.date", right: 123, y: 744, size: 9 }, // header date
    { key: "consent.date", right: 521, y: 419, size: 9 },
    { key: "consent.driver_name", right: 424, y: 419 },
    { key: "consent.driver_id", right: 293, y: 419 },
    { key: "vehicle.plate", right: 163, y: 419 },
    { key: "consent.driver_address", right: 522, y: 341, size: 9 },
    { key: "driver.license_number", right: 364, y: 341 },
    { key: "accident.date", right: 244, y: 341, size: 9 },
    { key: "consent.signature", right: 150, y: 341 },
  ],
};

// ליברה — "הסכמת בעל רכב/נהג" (two tables; only the driver table is filled). Page 2
// is the bank-details sheet, left untouched.
const libra: Template = {
  insurer: "ליברה",
  srcFile: "consent-libra.pdf",
  fields: [
    // Tight 12pt rows: size 9 keeps the text clear of the row above.
    { key: "vehicle.plate", right: 287, y: 672, size: 9 },
    { key: "insured.full_name", right: 287, y: 658, size: 9 },
    { key: "consent.driver_name", right: 425, y: 367 },
    { key: "consent.driver_id", right: 308, y: 367 },
    { key: "consent.driver_address", right: 221, y: 367, size: 9 },
    { key: "driver.license_number", right: 425, y: 310 },
    { key: "consent.date", right: 308, y: 310, size: 9 },
    { key: "consent.signature", right: 221, y: 310 },
  ],
};

// כלל — "נספח ב' 2 — נוסח הסכמת הנהג". The asset is page 8 of the 2025 claim kit
// (כלל_ערכת_תביעה_2025.pdf) extracted on its own; the kit's other pages are the
// accident notice and unrelated appendices.
const clal: Template = {
  insurer: "כלל",
  srcFile: "consent-clal.pdf",
  fields: [
    { key: "consent.date", right: 140, y: 682, size: 9 }, // header date
    { key: "consent.date", right: 488, y: 383, size: 9 },
    { key: "consent.driver_name", right: 396, y: 383 },
    { key: "consent.driver_id", right: 306, y: 383 },
    { key: "vehicle.plate", right: 214, y: 383 },
    { key: "consent.driver_address", right: 452, y: 308, size: 9 },
    { key: "driver.license_number", right: 303, y: 308 },
    { key: "accident.date", right: 502, y: 216 },
    { key: "consent.signature", right: 226, y: 216 },
  ],
};

export const consentTemplates: Partial<Record<string, Template>> = { migdal, aig, harel, shlomo, libra, clal };

const TP_TRACKS = new Set(["third_party_report", "third_party_settlement"]);

// Which insurer's consent form this claim needs: the one the claim is filed with. A
// third-party claim is filed with the other side's insurer (stored as the wizard's
// Hebrew label); any other claim with the client's own.
export function consentInsurerKey(claim: {
  claimType: string | null;
  policyInsurer: string | null;
  tpInsurer?: string | null;
}): string | null {
  if (claim.claimType && TP_TRACKS.has(claim.claimType)) {
    const tp = claim.tpInsurer?.trim();
    return INSURERS.find((i) => i.key === tp || i.label === tp)?.key ?? null;
  }
  return claim.policyInsurer || null;
}

export function consentTemplateFor(claim: Parameters<typeof consentInsurerKey>[0]): Template | null {
  const key = consentInsurerKey(claim);
  return (key && consentTemplates[key]) || null;
}

// Whether a download link may be offered: the insurer's form is mapped AND the claim
// has data to fill it with. Both download routes refuse without either, so every
// place that shows the link asks this instead of consentTemplateFor alone — a claim
// with no wizard submission would otherwise get a link that leads to an error.
export function consentFormReady(
  claim: Parameters<typeof consentInsurerKey>[0],
  summary: ClaimSummaryJson,
): boolean {
  return !!consentTemplateFor(claim) && !!effectiveClaimData(summary);
}

type Person = { first_name?: string; last_name?: string; id_number?: string };
const fullName = (p: Person | undefined) =>
  [p?.first_name, p?.last_name].map((s) => s?.trim()).filter(Boolean).join(" ");

// The consent block, derived from the claim. The driver is whoever drove; with no
// driver on record (a parked car) it is the policyholder, whose licence the wizard
// asked for. The address is only known for the policyholder.
// `signature` is the policyholder's name when they are the driver and signed the
// wizard's declaration; empty otherwise, leaving the box for a hand signature.
export function consentFields(data: ClaimData, todayIso: string) {
  const insured = data.insured;
  const driverName = fullName(data.driver);
  const insuredDrove =
    !driverName ||
    (!!data.driver?.id_number && data.driver.id_number === insured?.id_number) ||
    driverName === fullName(insured);
  const who: Person | undefined = driverName ? data.driver : insured;
  const insuredAddress =
    insured?.address_line?.trim() ||
    [[insured?.street, insured?.house_no].filter(Boolean).join(" "), insured?.city]
      .map((s) => s?.trim())
      .filter(Boolean)
      .join(", ");
  return {
    date: toILDate(todayIso),
    driver_name: fullName(who),
    driver_id: who?.id_number ?? "",
    driver_address: data.driver?.address_line?.trim() || (insuredDrove ? insuredAddress : ""),
    signature: insuredDrove && data.declarations?.data_consent ? fullName(insured) : "",
  };
}

export async function fillConsentForm(
  template: Template,
  data: ClaimData,
  todayIso = new Date().toISOString().slice(0, 10),
): Promise<Uint8Array> {
  return fillForm(template, { ...data, consent: consentFields(data, todayIso) });
}
