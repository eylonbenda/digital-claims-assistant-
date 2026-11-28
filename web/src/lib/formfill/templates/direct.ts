import type { Template } from "../engine";

// Coordinate map: canonical field -> position on ביטוח ישיר (Direct Insurance) "ספח א' - רישום פרטי התאונה".
// Source: docs/accidentStatementPdf/ביטוח_ישיר_טופס_הודעה.pdf — 1 page A4, text layer present but every
// blank is a run of underscores inside one text item (no per-blank positions) → blank extents were
// measured from a 2x render. Fill sits on the underline: `right` = blank's right edge minus ~2pt,
// `y` = underline + ~2.5pt. Checkboxes are small vector squares to the RIGHT of their label;
// [x,y] is the X's lower-left = box centre minus (3, 3.3) at size 9.
// The third-party block is two side-by-side columns: RIGHT column = vehicle 0, LEFT = vehicle 1
// (left column = right column minus 264pt). Short blanks (~60-80pt) → small font.
//
// SCHEMA GAPS (on the form, no canonical key): insured work phone, driver-is-insured/other boxes
// (מבוטח/אחר), driver gender (ז/נ, insured + third parties), no claim_type / insurance_type /
// fault boxes on the form, third-party driver address / home+work phones / make+model, insured
// "מבוטח" signature, declaration ID number, police licence-revocation (שלילת רשיון), injured
// persons phone + location (1 in-car / 2 pedestrian), injury-point (מוקד פגיעה) diagram, trip
// types taxi/paid_transport, area_type junction.
// third_parties.N.phone = the policy-owner phone row; id_number = the DRIVER's ת.ז (that is the
// only ID cell in each column).
const direct: Template = {
  insurer: "ביטוח ישיר",
  srcFile: "direct.pdf",
  fields: [
    // ── פרטי המבוטח בביטוח ישיר ───────────────────────────────────────────
    { key: "insured.full_name", right: 499, y: 724.5, size: 9 },
    { key: "insured.address_line", right: 279, y: 724.5, size: 9 },
    { key: "policy_number", right: 499, y: 710, size: 9 },
    { key: "insured.phone", right: 391, y: 710, size: 9 },
    { key: "insured.mobile", right: 129, y: 710, size: 9 },
    { key: "vehicle.manufacturer", right: 493, y: 697, size: 8.5 },
    { key: "vehicle.model", right: 440, y: 697, size: 8.5 },
    { key: "vehicle.year", right: 365, y: 697, size: 9 },
    { key: "vehicle.plate", right: 259, y: 697, size: 9 },
    { key: "vehicle.odometer", right: 129, y: 697, size: 9 },

    // ── הנהג ברכב בעת האירוע ──────────────────────────────────────────────
    { key: "driver.full_name", right: 519, y: 651.5, size: 9 },
    { key: "driver.id_number", right: 424, y: 651.5, size: 9 },
    { key: "driver.birth_date", right: 243, y: 651.5, size: 9 },
    { key: "driver.license_number", right: 109, y: 651.5, size: 9 },
    { key: "driver.license_date", right: 474, y: 638, size: 9 },
    { key: "driver.address_line", right: 369, y: 638, size: 9 },
    { key: "driver.phone", right: 156, y: 638, size: 9 },

    // ── פרטי האירוע ───────────────────────────────────────────────────────
    { key: "accident.date", right: 497, y: 592, size: 9 },
    { key: "accident.time", right: 391, y: 592, size: 9 },
    { key: "accident.location", right: 252, y: 592, size: 9 },
    { key: "accident.description", right: 497, y: 578.5, size: 9, width: 460, lineHeight: 13.5, maxLines: 3 },
    { key: "damage.insured_vehicle", right: 507, y: 537.5, size: 9, width: 470, lineHeight: 13.5, maxLines: 3 },

    // ── המקרה אירע / סוג הדרך ─────────────────────────────────────────────
    { key: "accident.trip_type", type: "checkbox", size: 9, options: { private: [492, 459.7], to_from_work: [417, 458.7], work: [309, 458.7] } },
    // "parking" has two boxes (closed/open) → open lot; "junction" has no box.
    { key: "accident.area_type", type: "checkbox", size: 9, options: { intercity: [509, 444.7], urban: [432, 443.7], parking: [315, 443.7] } },

    // ── פרטי צד ג׳ — vehicle 0 (right column) ────────────────────────────
    { key: "third_parties.0.driver_name", right: 510, y: 334, size: 8.5 },
    { key: "third_parties.0.id_number", right: 405, y: 334, size: 9 },
    { key: "third_parties.0.insurer", right: 498, y: 293, size: 8.5 },
    { key: "third_parties.0.policy_number", right: 373, y: 293, size: 9 },
    { key: "third_parties.0.vehicle_plate", right: 383, y: 279.5, size: 9 },
    { key: "third_parties.0.owner_name", right: 472, y: 265.5, size: 7.5 },
    { key: "third_parties.0.phone", right: 383, y: 265.5, size: 9 },
    { key: "third_parties.0.address", right: 516, y: 252.5, size: 8.5 },

    // ── vehicle 1 (left column) ──────────────────────────────────────────
    { key: "third_parties.1.driver_name", right: 246, y: 334, size: 8.5 },
    { key: "third_parties.1.id_number", right: 141, y: 334, size: 9 },
    { key: "third_parties.1.insurer", right: 234, y: 293, size: 8.5 },
    { key: "third_parties.1.policy_number", right: 109, y: 293, size: 9 },
    { key: "third_parties.1.vehicle_plate", right: 119, y: 279.5, size: 9 },
    { key: "third_parties.1.owner_name", right: 208, y: 265.5, size: 7.5 },
    { key: "third_parties.1.phone", right: 119, y: 265.5, size: 9 },
    { key: "third_parties.1.address", right: 252, y: 252.5, size: 8.5 },

    // ── מעורבות המשטרה ────────────────────────────────────────────────────
    { key: "accident.police.station", right: 409, y: 202.5, size: 8.5 },
    { key: "accident.police.log_number", right: 261, y: 202.5, size: 9 },

    // ── עדים ──────────────────────────────────────────────────────────────
    { key: "witnesses.0.name", right: 504, y: 160.5, size: 8.5 },
    { key: "witnesses.0.address", right: 349, y: 160.5, size: 8.5 },
    { key: "witnesses.0.phone", right: 156, y: 160.5, size: 8.5 },
    { key: "witnesses.1.name", right: 504, y: 141.5, size: 8.5 },
    { key: "witnesses.1.address", right: 349, y: 141.5, size: 8.5 },
    { key: "witnesses.1.phone", right: 156, y: 141.5, size: 8.5 },

    // ── נפגעי גוף (table, 2 rows) ─────────────────────────────────────────
    { key: "injured_persons.0.name", right: 556, y: 77, size: 8 },
    { key: "injured_persons.0.id_number", right: 469, y: 77, size: 8 },
    { key: "injured_persons.0.address", right: 295, y: 77, size: 7.5 },
    { key: "injured_persons.0.injury_nature", right: 207, y: 77, size: 8 },
    { key: "injured_persons.1.name", right: 556, y: 61, size: 8 },
    { key: "injured_persons.1.id_number", right: 469, y: 61, size: 8 },
    { key: "injured_persons.1.address", right: 295, y: 61, size: 7.5 },
    { key: "injured_persons.1.injury_nature", right: 207, y: 61, size: 8 },

    // ── Declaration ───────────────────────────────────────────────────────
    { key: "declarations.date", right: 112, y: 31, size: 9 },
    { key: "declarations.signatory_name", right: 350, y: 31, size: 9 },
  ],
};

export default direct;
