import { describe, expect, test } from "vitest";
import type { ComputedItem } from "@/lib/claims/checklist";
import { INSURER_DIRECTORY } from "./directory";
import { matchInsurer } from "./match";
import { buildSubject } from "./subject";
import { buildBody, joinBody } from "./body";
import { composeSubmission, otherDocuments, type SubmissionClaim } from "./compose";

const CLAIM: SubmissionClaim = {
  id: "a1b2c3d4-0000-0000-0000-000000000000",
  claimType: "third_party_report",
  clientName: "דור פרידמן",
  ourPlate: "4834834",
  tpPlate: "1122334",
  eventDate: "2026-10-16",
  atFaultInsurer: "phoenix",
  policyInsurer: null,
  agencyName: "מוסך הדגמה",
};

function doc(key: string, label: string, docType: string, done = true): ComputedItem {
  return { key, label, kind: "doc", docType, mandatory: true, blocking: false, section: "base", done };
}

describe("directory", () => {
  test("every address is well-formed and its domain is listed for inbound labelling", () => {
    for (const entry of Object.values(INSURER_DIRECTORY)) {
      for (const addr of [entry.policyEmail, entry.thirdPartyEmail]) {
        if (addr === null) continue;
        expect(addr).toMatch(/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/);
        expect(entry.domains).toContain(addr.split("@")[1]);
      }
    }
  });
  test("the addresses the user supplied on 2026-11-19", () => {
    const d = INSURER_DIRECTORY;
    expect([d.clal.policyEmail, d.clal.thirdPartyEmail]).toEqual(["tviot-r@clal-ins.co.il", null]);
    expect([d.migdal.policyEmail, d.migdal.thirdPartyEmail]).toEqual(["cart@migdal.co.il", "avitalmi@migdal.co.il"]);
    expect([d.menora.policyEmail, d.menora.thirdPartyEmail]).toEqual(["merkazd@menora.co.il", "merkazd@menora.co.il"]);
    expect([d.shomera.policyEmail, d.shomera.thirdPartyEmail]).toEqual(["tvihesder@shomera.co.il", null]);
    expect([d.ayalon.policyEmail, d.ayalon.thirdPartyEmail]).toEqual(["tviot_rechev@ayalon-ins.co.il", "kalgimel@ayalon-ins.co.il"]);
    expect([d.hachshara.policyEmail, d.hachshara.thirdPartyEmail]).toEqual(["hesder2@hcsra.co.il", null]);
    expect([d.libra.policyEmail, d.libra.thirdPartyEmail]).toEqual([null, "tviotg@lbr.co.il"]);
    expect([d.phoenix.policyEmail, d.phoenix.thirdPartyEmail]).toEqual([null, null]);
  });
  test("covers every wizard insurer key", () => {
    for (const k of ["migdal", "menora", "phoenix", "clal", "shomera", "aig"]) {
      expect(INSURER_DIRECTORY[k]).toBeDefined();
    }
  });
});

describe("matchInsurer", () => {
  test("exact label match with surrounding whitespace", () => {
    expect(matchInsurer("הפניקס ")).toBe("phoenix");
    expect(matchInsurer(" כלל")).toBe("clal");
  });
  test("key match", () => {
    expect(matchInsurer("phoenix")).toBe("phoenix");
  });
  test("no fuzzy matching", () => {
    expect(matchInsurer("פניקס!")).toBeNull();
    expect(matchInsurer("הפניקס חברה לביטוח")).toBeNull();
  });
  test("empty / null", () => {
    expect(matchInsurer("")).toBeNull();
    expect(matchInsurer(null)).toBeNull();
  });
});

describe("buildSubject", () => {
  test("third-party subject carries both plates, dd/mm/yyyy and the short id", () => {
    const s = buildSubject(CLAIM);
    expect(s).toBe(
      "תביעת נזקי רכוש — אירוע מיום 16/10/2026 — מבוטחכם 1122334 — נפגע 4834834 — a1b2c3d4",
    );
  });
  test("own-policy subject", () => {
    const s = buildSubject({ ...CLAIM, claimType: "own_policy", policyInsurer: "migdal" });
    expect(s).toContain("הודעה על תאונה");
    expect(s).toContain("16/10/2026");
    expect(s).toContain("4834834");
    expect(s).toContain("a1b2c3d4");
  });
  test("settlement subject", () => {
    const s = buildSubject({ ...CLAIM, claimType: "third_party_settlement" });
    expect(s).toContain("בקשת הסדר");
    expect(s).toContain("1122334");
  });
  test("missing third-party plate renders לא ידוע", () => {
    const s = buildSubject({ ...CLAIM, tpPlate: null });
    expect(s).toContain("מבוטחכם לא ידוע");
  });
});

describe("buildBody", () => {
  test("lists exactly the given attachment labels", () => {
    const body = buildBody(CLAIM, ["טופס הודעה על תאונה", "חשבונית מוסך"]);
    expect(body).toContain("המסמכים המצורפים:");
    expect(body).toContain("- טופס הודעה על תאונה");
    expect(body).toContain("- חשבונית מוסך");
    expect(body).toContain("מוסך הדגמה");
  });
});

describe("composeSubmission", () => {
  const checklist: ComputedItem[] = [
    doc("garage_invoice", "חשבונית מוסך", "garage_invoice"),
    doc("appraiser_report", "דוח שמאי", "appraiser_report", false),
  ];
  const docs = [{ type: "garage_invoice", storage_path: "c/1/invoice.pdf" }];
  const forms = [{ insurer: "phoenix", storage_path: "c/1/form.pdf" }];

  test("unknown track composes nothing", () => {
    const r = composeSubmission({
      claim: { ...CLAIM, claimType: "unknown" },
      checklist,
      docs,
      forms,
      demandForms: [],
    });
    expect(r).toBeNull();
  });

  test("insurerKey resolves but recipient stays null without a directory address", () => {
    const r = composeSubmission({ claim: CLAIM, checklist, docs, forms, demandForms: [] });
    if (!r) throw new Error("expected submission");
    expect(r.insurerKey).toBe("phoenix");
    expect(r.recipient).toBeNull();
    expect(r.verified).toBe(false);
  });

  test("own policy goes to the policy insurer's policy desk", () => {
    const r = composeSubmission({
      claim: { ...CLAIM, claimType: "own_policy", policyInsurer: "migdal", atFaultInsurer: "ayalon" },
      checklist, docs, forms, demandForms: [],
    });
    expect(r).toMatchObject({ insurerKey: "migdal", recipient: "cart@migdal.co.il", verified: true });
  });

  test.each(["third_party_report", "third_party_settlement"] as const)(
    "%s goes to the at-fault insurer's third-party desk",
    (claimType) => {
      const r = composeSubmission({
        claim: { ...CLAIM, claimType, policyInsurer: "clal", atFaultInsurer: "מגדל" },
        checklist, docs, forms, demandForms: [],
      });
      expect(r).toMatchObject({ insurerKey: "migdal", recipient: "avitalmi@migdal.co.il", verified: true });
    },
  );

  test("a desk we have no address for falls back to manual entry", () => {
    // Clal: policy address only.
    const r = composeSubmission({
      claim: { ...CLAIM, atFaultInsurer: "clal" },
      checklist, docs, forms, demandForms: [],
    });
    expect(r).toMatchObject({ insurerKey: "clal", recipient: null, verified: false });
  });

  test("attachments = generated form + uploaded mandatory docs with Hebrew labels", () => {
    const r = composeSubmission({ claim: CLAIM, checklist, docs, forms, demandForms: [] });
    if (!r) throw new Error("expected submission");
    expect(r.attachments).toEqual([
      { label: "טופס הודעה על תאונה", storagePath: "c/1/form.pdf" },
      { label: "חשבונית מוסך", storagePath: "c/1/invoice.pdf" },
    ]);
    expect(r.body).toContain("- חשבונית מוסך");
  });
});

describe("composeSubmission — optional doc types", () => {
  const optional = (done: boolean): ComputedItem => ({
    ...doc("bank_details", "פרטי חשבון בנק", "bank_details", done),
    mandatory: false,
  });

  test("an optional doc on file reaches the insurer", () => {
    const r = composeSubmission({
      claim: CLAIM,
      checklist: [optional(true)],
      docs: [{ type: "bank_details", storage_path: "c/1/bank.pdf" }],
      forms: [],
      demandForms: [],
    });
    if (!r) throw new Error("expected submission");
    expect(r.attachments).toEqual([{ label: "פרטי חשבון בנק", storagePath: "c/1/bank.pdf" }]);
    expect(r.body).toContain("- פרטי חשבון בנק");
  });

  test("an optional doc that was never uploaded is not listed", () => {
    const r = composeSubmission({ claim: CLAIM, checklist: [optional(false)], docs: [], forms: [], demandForms: [] });
    if (!r) throw new Error("expected submission");
    expect(r.attachments).toEqual([]);
  });
});

describe("composeSubmission — multi-file doc types", () => {
  test("every uploaded file of a mandatory type is listed, numbered", () => {
    const checklist2: ComputedItem[] = [
      doc("car_photo", "תמונות נזק", "car_photo"),
    ];
    const docs2 = [
      { type: "car_photo", storage_path: "c/1/p1.jpg" },
      { type: "car_photo", storage_path: "c/1/p2.jpg" },
    ];
    const r = composeSubmission({ claim: CLAIM, checklist: checklist2, docs: docs2, forms: [], demandForms: [] });
    if (!r) throw new Error("expected submission");
    expect(r.attachments).toEqual([
      { label: "תמונות נזק (1/2)", storagePath: "c/1/p1.jpg" },
      { label: "תמונות נזק (2/2)", storagePath: "c/1/p2.jpg" },
    ]);
  });
});

describe("composeSubmission — demand form", () => {
  const checklist: ComputedItem[] = [doc("demand_form", "דרישה מהמבטח", "demand_form")];

  test("a generated demand form is attached when none was uploaded", () => {
    const r = composeSubmission({
      claim: CLAIM,
      checklist,
      docs: [],
      forms: [],
      demandForms: [{ storage_path: "c/1/demand.pdf" }],
    });
    if (!r) throw new Error("expected submission");
    expect(r.attachments).toContainEqual({ label: "טופס דרישה", storagePath: "c/1/demand.pdf" });
  });

  test("an uploaded demand form wins over a generated one", () => {
    const r = composeSubmission({
      claim: CLAIM,
      checklist,
      docs: [{ type: "demand_form", storage_path: "c/1/libra.pdf" }],
      forms: [],
      demandForms: [{ storage_path: "c/1/demand.pdf" }],
    });
    if (!r) throw new Error("expected submission");
    const paths = r.attachments.map((a) => a.storagePath);
    expect(paths).toContain("c/1/libra.pdf");
    expect(paths).not.toContain("c/1/demand.pdf");
  });

  test("an uploaded demand form wins even when it is not on the checklist", () => {
    const r = composeSubmission({
      claim: CLAIM,
      checklist: [],
      docs: [{ type: "demand_form", storage_path: "c/1/libra.pdf" }],
      forms: [],
      demandForms: [{ storage_path: "c/1/demand.pdf" }],
    });
    if (!r) throw new Error("expected submission");
    expect(r.attachments.map((a) => a.storagePath)).not.toContain("c/1/demand.pdf");
  });

  test.each(["own_policy", "third_party_settlement"] as const)(
    "a stale generated demand form is not attached on %s",
    (claimType) => {
      const r = composeSubmission({
        claim: { ...CLAIM, claimType, policyInsurer: "migdal" },
        checklist: [],
        docs: [],
        forms: [],
        demandForms: [{ storage_path: "c/1/demand.pdf" }],
      });
      if (!r) throw new Error("expected submission");
      expect(r.attachments.map((a) => a.storagePath)).not.toContain("c/1/demand.pdf");
      expect(r.body).not.toContain("טופס דרישה");
    },
  );
});

describe("composeSubmission — one file under two types", () => {
  test("a report that holds the fee invoice is attached once, under both labels", () => {
    const r = composeSubmission({
      claim: CLAIM,
      checklist: [
        doc("appraiser_report", "דוח שמאי", "appraiser_report"),
        doc("assessor_fee_invoice", 'חשבון שכ"ט שמאי', "assessor_fee_invoice"),
      ],
      docs: [
        { type: "appraiser_report", storage_path: "c/1/report.pdf" },
        { type: "assessor_fee_invoice", storage_path: "c/1/report.pdf" },
      ],
      forms: [],
      demandForms: [],
    });
    if (!r) throw new Error("expected submission");
    expect(r.attachments).toEqual([{ label: 'דוח שמאי + חשבון שכ"ט שמאי', storagePath: "c/1/report.pdf" }]);
    expect(r.body).toContain('- דוח שמאי + חשבון שכ"ט שמאי');
  });
});

describe("composeSubmission — the clerk's file selection", () => {
  const checklist: ComputedItem[] = [doc("vehicle_reg", "רישיון רכב", "vehicle_reg"), doc("car_photo", "תמונות נזק", "car_photo")];
  const docs = [
    { type: "vehicle_reg", storage_path: "docs/reg.pdf" },
    { type: "car_photo", storage_path: "docs/photo.jpg" },
  ];
  const input = { claim: CLAIM, checklist, docs, forms: [], demandForms: [] };

  test("drops an excluded file and adds an extra one, and the body lists what is left", () => {
    const r = composeSubmission({
      ...input,
      selection: { exclude: ["docs/photo.jpg"], extras: [{ label: "אחר", storagePath: "docs/letter.pdf" }] },
    })!;
    expect(r.attachments).toEqual([
      { label: "רישיון רכב", storagePath: "docs/reg.pdf" },
      { label: "אחר", storagePath: "docs/letter.pdf" },
    ]);
    expect(r.body).toContain("- רישיון רכב\n- אחר");
    expect(r.body).not.toContain("תמונות נזק");
  });

  test("an extra already in the packet is attached once", () => {
    const r = composeSubmission({
      ...input, selection: { exclude: [], extras: [{ label: "אחר", storagePath: "docs/reg.pdf" }] },
    })!;
    expect(r.attachments.map((a) => a.storagePath)).toEqual(["docs/reg.pdf", "docs/photo.jpg"]);
  });

  test("with every file excluded the body has no attachment list", () => {
    const r = composeSubmission({ ...input, selection: { exclude: ["docs/reg.pdf", "docs/photo.jpg"], extras: [] } })!;
    expect(r.attachments).toEqual([]);
    expect(r.body).not.toContain("המסמכים המצורפים");
  });

  test("bodyParts + the labels rebuild the same body (what the panel does)", () => {
    const r = composeSubmission(input)!;
    expect(joinBody(r.bodyParts, r.attachments.map((a) => a.label))).toBe(r.body);
    expect(r.body).toBe(buildBody(CLAIM, ["רישיון רכב", "תמונות נזק"]));
  });
});

describe("otherDocuments", () => {
  test("lists the claim's files outside the default packet, numbering same-type files", () => {
    const others = otherDocuments(
      [
        { id: "d1", type: "vehicle_reg", storage_path: "docs/reg.pdf" },
        { id: "d2", type: "other", storage_path: "docs/a.pdf" },
        { id: "d3", type: "other", storage_path: "docs/b.pdf" },
        { id: "d4", type: "police_report", storage_path: "docs/police.pdf" },
      ],
      new Set(["docs/reg.pdf"]),
    );
    expect(others.map((d) => d.id)).toEqual(["d2", "d3", "d4"]);
    expect(others[0].label).toMatch(/\(1\/2\)$/);
    expect(others[1].label).toMatch(/\(2\/2\)$/);
    expect(others[2].label).not.toMatch(/\(/);
  });

  test("one stored file filed under two types is offered once", () => {
    const others = otherDocuments(
      [
        { id: "d1", type: "other", storage_path: "docs/same.pdf" },
        { id: "d2", type: "police_report", storage_path: "docs/same.pdf" },
      ],
      new Set(),
    );
    expect(others.map((d) => d.id)).toEqual(["d1"]);
  });
});

describe("composeSubmission — formInsurer", () => {
  const forms = [{ insurer: "hachshara", storage_path: "c/1/form.pdf" }];
  const own = { ...CLAIM, claimType: "own_policy" as const, policyInsurer: "shlomo" };

  test("own_policy reports the insurer the attached form was filled for", () => {
    const r = composeSubmission({ claim: own, checklist: [], docs: [], forms, demandForms: [] });
    expect(r?.formInsurer).toBe("hachshara");
  });

  test("not reported when the clerk left the form out of the packet", () => {
    const r = composeSubmission({
      claim: own, checklist: [], docs: [], forms, demandForms: [],
      selection: { exclude: ["c/1/form.pdf"], extras: [] },
    });
    expect(r?.formInsurer).toBeNull();
  });

  test("never on third-party tracks — their form is the client's own insurer's by design", () => {
    const r = composeSubmission({ claim: CLAIM, checklist: [], docs: [], forms, demandForms: [] });
    expect(r?.formInsurer).toBeNull();
  });
});
