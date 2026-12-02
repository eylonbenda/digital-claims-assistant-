// "הסכמה למסירת מידע ממשרד הרישוי" — the consent form that stands in for the missing
// side of a one-sided driving licence (see ClaimFlags.licence_one_side). Each insurer
// has its own flat PDF; they are filled with the same text-overlay engine as the
// accident notice, from the same canonical ClaimData.
//
// Only the DRIVER's consent is filled: that is the section the licence case needs.
// The vehicle-owner section and the bank details stay blank — the registered owner is
// not necessarily the policyholder, and the bank block is for theft / total loss only.
// The signature box is never drawn: a typed name is not a signature on a consent to
// release government records. The form is produced ready to SIGN, not signed.
import { fillForm, type Template } from "./engine";
import type { ClaimData } from "./types";
import { INSURERS } from "@/lib/collection/claim-state";
import { toILDate } from "@/lib/dates";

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
  ],
};

// Insurer key (as in formfill/templates) → consent template. An insurer missing here
// simply has no pre-filled form: the office sends the blank one by hand, as before.
export const consentTemplates: Partial<Record<string, Template>> = { migdal };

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

type Person = { first_name?: string; last_name?: string; id_number?: string };
const fullName = (p: Person | undefined) =>
  [p?.first_name, p?.last_name].map((s) => s?.trim()).filter(Boolean).join(" ");

// The consent block, derived from the claim. The driver is whoever drove; with no
// driver on record (a parked car) it is the policyholder, whose licence the wizard
// asked for. The address is only known for the policyholder.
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
  };
}

export async function fillConsentForm(
  template: Template,
  data: ClaimData,
  todayIso = new Date().toISOString().slice(0, 10),
): Promise<Uint8Array> {
  return fillForm(template, { ...data, consent: consentFields(data, todayIso) });
}
