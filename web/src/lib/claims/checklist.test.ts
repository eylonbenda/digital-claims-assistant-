import { describe, it, expect } from "vitest";
import { TP_LICENCE_FROM, computeChecklist, readinessCount, chaseableLabels, chaseItemLabels, chaseItems, clientRequestedItems, missingLateDocItems, satisfiedDocTypes, claimFlags, licenceOneSide, type ClaimFlags } from "./checklist";

const NO_FLAGS: ClaimFlags = {
  theft: false, lien: false, business_use: false,
  policy_activated: false, garage_network_rider: false, licence_one_side: false, no_repair: false,
};

function ownPolicy(over: Partial<ClaimFlags> = {}) {
  return computeChecklist("own_policy", new Set(), false, {}, { ...NO_FLAGS, ...over });
}

const blockingKeys = (items: { key: string; blocking: boolean; done: boolean }[]) =>
  items.filter((i) => i.blocking && !i.done).map((i) => i.key);

describe("computeChecklist — own_policy conditional docs", () => {
  it("does not block on conditional docs when no circumstance flag is set", () => {
    const keys = blockingKeys(ownPolicy());
    expect(keys).not.toContain("police_report");
    expect(keys).not.toContain("keys");
    expect(keys).not.toContain("lien_release");
    // The base docs still block — this narrows the rule, it doesn't disable readiness.
    expect(keys).toContain("accident_form");
    expect(keys).toContain("drivers_license");
    expect(keys).toContain("vehicle_reg");
  });

  it("keeps the conditional items listed so the agent can still act on them", () => {
    const listed = ownPolicy().map((i) => i.key);
    expect(listed).toEqual(expect.arrayContaining(["police_report", "keys", "lien_release"]));
  });

  it("blocks on the police report and keys once theft is flagged", () => {
    const keys = blockingKeys(ownPolicy({ theft: true }));
    expect(keys).toContain("police_report");
    expect(keys).toContain("keys");
    expect(keys).not.toContain("lien_release");
  });

  it("blocks on the lien release only when the vehicle is flagged as encumbered", () => {
    const keys = blockingKeys(ownPolicy({ lien: true }));
    expect(keys).toContain("lien_release");
    expect(keys).not.toContain("police_report");
  });

  it("clears the blocking conditional once the document is uploaded", () => {
    const items = computeChecklist(
      "own_policy", new Set(["police_report", "keys"]), false, {},
      { ...NO_FLAGS, theft: true },
    );
    expect(blockingKeys(items)).not.toContain("police_report");
    expect(items.find((i) => i.key === "keys")?.done).toBe(true);
  });
});

describe("computeChecklist — third_party_report document timing", () => {
  const items = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
  const item = (key: string) => items.find((i) => i.key === key);

  it("asks for אישור אי-הגשה at the start and keeps it blocking", () => {
    expect(item("no_claim_confirmation")).toMatchObject({ section: "base", mandatory: true, blocking: true });
  });

  it("asks for עבר ביטוחי at the start as required, without gating submission", () => {
    expect(item("insurance_history")).toMatchObject({ section: "base", mandatory: true, blocking: false });
  });

  it("treats the bank / account confirmation as optional", () => {
    expect(item("bank_details")).toMatchObject({ mandatory: false, blocking: false });
  });

  it("keeps אישור הפסדים post-repair: it depends on the client's own insurer paying out", () => {
    const activated = computeChecklist(
      "third_party_report", new Set(), false, {}, { ...NO_FLAGS, policy_activated: true },
    );
    expect(activated.find((i) => i.key === "loss_confirmation")).toMatchObject({ section: "late", mandatory: true });
  });
});

describe("chaseItemLabels", () => {
  it("asks the client for blocking docs and for required start-of-claim docs that don't block", () => {
    const items = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
    const labels = chaseItemLabels(items);
    expect(labels).toContain("אישור אי-הגשת תביעה");
    expect(labels).toContain("עבר ביטוחי");
  });

  it("never asks for the demand letter, the generated form, or optional docs", () => {
    const items = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
    const labels = chaseItemLabels(items);
    expect(labels).not.toContain("מכתב דרישה");
    expect(labels).not.toContain("טופס הודעה על תאונה");
    expect(labels).not.toContain("פרטי חשבון בנק");
  });

  it("drops a doc once it is on file", () => {
    const items = computeChecklist("third_party_report", new Set(["insurance_history"]), false, {}, NO_FLAGS);
    expect(chaseItemLabels(items)).not.toContain("עבר ביטוחי");
  });
});

describe("computeChecklist — third_party_report", () => {
  it("lists the repair receipt as required but does not let it gate readiness", () => {
    const items = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
    const receipt = items.find((i) => i.key === "repair_receipt");
    expect(receipt?.mandatory).toBe(true);
    expect(receipt?.blocking).toBe(false);
    // The invoice it's paired with still blocks — only the receipt was relaxed.
    expect(blockingKeys(items)).toContain("garage_invoice");
  });

  it("still swaps no_claim_confirmation for loss_confirmation on policy_activated", () => {
    const off = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
    expect(off.map((i) => i.key)).toContain("no_claim_confirmation");
    expect(off.map((i) => i.key)).not.toContain("loss_confirmation");

    const on = computeChecklist(
      "third_party_report", new Set(), false, {}, { ...NO_FLAGS, policy_activated: true },
    );
    expect(on.map((i) => i.key)).not.toContain("no_claim_confirmation");
    expect(on.find((i) => i.key === "loss_confirmation")?.mandatory).toBe(true);
  });

  it("marks demand_form as not client-suppliable — the agent drafts and sends this demand letter, not the client", () => {
    const items = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
    expect(items.find((i) => i.key === "demand_form")?.clientSuppliable).toBe(false);
    // Ordinary client-photographed docs are unaffected.
    expect(items.find((i) => i.key === "car_photo")?.clientSuppliable).toBeUndefined();
  });
});

describe("chaseableLabels", () => {
  it("keeps a blocking doc the client can supply", () => {
    expect(chaseableLabels([{ kind: "doc", label: "רישיון רכב" }])).toEqual(["רישיון רכב"]);
  });

  it("excludes a doc the agent produces (clientSuppliable: false), e.g. demand_form", () => {
    expect(
      chaseableLabels([{ kind: "doc", label: "מכתב דרישה", clientSuppliable: false }]),
    ).toEqual([]);
  });

  it("never asks the client for repair-side docs — the agent gets them from the garage / appraiser", () => {
    const REPAIR_SIDE = ["appraiser_report", "assessor_fee_invoice", "assessor_fee_receipt", "garage_invoice", "repair_receipt"];
    for (const track of ["own_policy", "third_party_report"]) {
      const items = computeChecklist(track, new Set(), false, {}, NO_FLAGS);
      const asked = [...chaseItems(items), ...missingLateDocItems(items), ...clientRequestedItems(items)];
      for (const k of REPAIR_SIDE) expect(asked.map((i) => i.key), `${track} ${k}`).not.toContain(k);
    }
    // Still tracked — and the invoice + appraiser report still gate submission.
    const tp = computeChecklist("third_party_report", new Set(), false, {}, NO_FLAGS);
    expect(blockingKeys(tp)).toEqual(expect.arrayContaining(["appraiser_report", "garage_invoice"]));
  });

  it("excludes form and milestone kinds regardless of clientSuppliable", () => {
    expect(
      chaseableLabels([
        { kind: "form", label: "טופס הודעה על תאונה" },
        { kind: "milestone", label: "רכב נכנס למוסך" },
      ]),
    ).toEqual([]);
  });
});

describe("satisfiedDocTypes — both sides of the licence", () => {
  const NEW = "2026-10-05T09:00:00Z"; // after BOTH_SIDES_LICENCE_FROM
  const OLD = "2026-09-01T09:00:00Z"; // a pilot claim from before the rule
  const d = (type: string) => ({ type });

  it("needs two licence images on a claim opened under the rule", () => {
    expect(satisfiedDocTypes([d("drivers_license")], NEW).has("drivers_license")).toBe(false);
    expect(
      satisfiedDocTypes([d("drivers_license"), d("drivers_license")], NEW).has("drivers_license"),
    ).toBe(true);
  });

  it("leaves every other document at one", () => {
    const s = satisfiedDocTypes([d("vehicle_reg"), d("car_photo")], NEW);
    expect(s.has("vehicle_reg")).toBe(true);
    expect(s.has("car_photo")).toBe(true);
  });

  // The ~50 pilot claims must not all flip back to incomplete and reopen their chases.
  it("accepts a single licence image on a claim opened before the rule", () => {
    expect(satisfiedDocTypes([d("drivers_license")], OLD).has("drivers_license")).toBe(true);
  });

  it("treats a missing or unparseable date as legacy", () => {
    expect(satisfiedDocTypes([d("drivers_license")]).has("drivers_license")).toBe(true);
    expect(satisfiedDocTypes([d("drivers_license")], null).has("drivers_license")).toBe(true);
    expect(satisfiedDocTypes([d("drivers_license")], "not-a-date").has("drivers_license")).toBe(true);
  });

  it("omits types with no uploads at all", () => {
    expect(satisfiedDocTypes([], NEW).size).toBe(0);
  });

  // The point of threading this through: one side must not close the chase task.
  it("keeps the licence blocking in the checklist until both sides are in", () => {
    const one = computeChecklist("own_policy", satisfiedDocTypes([d("drivers_license")], NEW), false, {}, NO_FLAGS);
    expect(one.find((i) => i.key === "drivers_license")!.done).toBe(false);

    const both = computeChecklist(
      "own_policy",
      satisfiedDocTypes([d("drivers_license"), d("drivers_license")], NEW),
      false,
      {},
      NO_FLAGS,
    );
    expect(both.find((i) => i.key === "drivers_license")!.done).toBe(true);
  });
});

describe("computeChecklist — generated demand form", () => {
  it("a demand form does not satisfy accident_form but does satisfy demand_form", () => {
    const items = computeChecklist("third_party_report", new Set(["demand_form"]), false, {}, NO_FLAGS);
    expect(items.find((i) => i.key === "accident_form")?.done).toBe(false);
    expect(items.find((i) => i.key === "demand_form")?.done).toBe(true);
  });
});

describe("computeChecklist — driving licence on the third-party tracks", () => {
  const AFTER = "2026-11-20T08:00:00Z";
  const BEFORE = "2026-11-01T08:00:00Z";
  const tp = (track: string, createdAt?: string | null, docs: string[] = []) =>
    computeChecklist(track, new Set(docs), false, {}, NO_FLAGS, undefined, createdAt);

  it("lists it as a mandatory, non-blocking base document on claims opened from the cutoff", () => {
    for (const track of ["third_party_report", "third_party_settlement"]) {
      const item = tp(track, AFTER).find((i) => i.key === "drivers_license");
      expect(item).toMatchObject({ mandatory: true, blocking: false, section: "base", done: false });
    }
    expect(tp("third_party_report", TP_LICENCE_FROM).some((i) => i.key === "drivers_license")).toBe(true);
  });

  it("leaves older claims, and callers that do not know the date, as they were", () => {
    for (const createdAt of [BEFORE, null, undefined, "not-a-date"]) {
      expect(tp("third_party_report", createdAt).some((i) => i.key === "drivers_license")).toBe(false);
      expect(tp("third_party_settlement", createdAt).some((i) => i.key === "drivers_license")).toBe(false);
    }
  });

  it("is chased on a new claim until the licence is on file", () => {
    expect(chaseItemLabels(tp("third_party_report", AFTER))).toContain("רישיון נהיגה");
    expect(chaseItemLabels(tp("third_party_report", AFTER, ["drivers_license"]))).not.toContain("רישיון נהיגה");
    expect(chaseItemLabels(tp("third_party_report", BEFORE))).not.toContain("רישיון נהיגה");
  });

  it("does not change own_policy, where the licence has no cutoff", () => {
    expect(tp("own_policy", null).find((i) => i.key === "drivers_license")).toMatchObject({ blocking: true });
  });
});

describe("readinessCount", () => {
  const opened = "2026-11-23T00:00:00Z";
  it("counts only the items that gate sending on third_party_report", () => {
    const docs = new Set(["vehicle_reg", "no_claim_confirmation", "appraiser_report", "assessor_fee_receipt", "garage_invoice"]);
    const items = computeChecklist("third_party_report", docs, false, {}, NO_FLAGS, new Set(), opened);
    // assessor_fee_receipt is uploaded but does not gate sending, so it is not counted.
    expect(readinessCount(items)).toEqual({ done: 4, total: 7 });
  });
  it("reaches full without optional documents or the payment milestone", () => {
    const docs = new Set(["vehicle_reg", "car_photo", "demand_form", "no_claim_confirmation", "appraiser_report", "garage_invoice"]);
    const items = computeChecklist("third_party_report", docs, true, {}, NO_FLAGS, new Set(), opened);
    expect(readinessCount(items)).toEqual({ done: 7, total: 7 });
  });
  it("counts a conditional document only once its flag is on", () => {
    expect(readinessCount(ownPolicy()).total).toBe(3);
    expect(readinessCount(ownPolicy({ lien: true })).total).toBe(4);
  });
  it("falls back to mandatory documents on a track that gates on nothing", () => {
    const items = computeChecklist("unknown", new Set(["vehicle_reg"]), false, {}, NO_FLAGS);
    expect(readinessCount(items)).toEqual({ done: 1, total: 4 });
  });
});

describe("one-sided licence (temporary / no back)", () => {
  const NEW = "2026-12-01T00:00:00Z";
  const one = [{ type: "drivers_license" }];

  it("a single licence image satisfies the licence only when the flag is on", () => {
    expect(satisfiedDocTypes(one, NEW).has("drivers_license")).toBe(false);
    expect(satisfiedDocTypes(one, NEW, true).has("drivers_license")).toBe(true);
  });

  it("adds a blocking consent form right after the licence on own_policy", () => {
    const items = ownPolicy({ licence_one_side: true });
    const at = items.findIndex((i) => i.key === "drivers_license");
    expect(items[at + 1].key).toBe("info_consent");
    expect(items[at + 1]).toMatchObject({ mandatory: true, blocking: true, section: "base", done: false });
    expect(chaseItemLabels(items)).toContain(items[at + 1].label);
  });

  it("lists no consent form on own_policy without the flag", () => {
    expect(ownPolicy().map((i) => i.key)).not.toContain("info_consent");
  });

  it("the consent takes the licence's standing on a third-party track, once, and is still chased", () => {
    const items = computeChecklist("third_party_report", new Set(), false, {}, { ...NO_FLAGS, licence_one_side: true }, new Set(), NEW);
    const consent = items.filter((i) => i.key === "info_consent");
    expect(consent).toHaveLength(1);
    expect(consent[0]).toMatchObject({ mandatory: true, blocking: false, section: "base" });
    expect(chaseItemLabels(items)).toContain(consent[0].label);
  });

  it("adds nothing where the track does not list the licence", () => {
    // Third-party claims opened before TP_LICENCE_FROM have no licence item.
    const items = computeChecklist("third_party_settlement", new Set(), false, {}, { ...NO_FLAGS, licence_one_side: true }, new Set(), "2026-10-01T00:00:00Z");
    expect(items.map((i) => i.key)).not.toContain("info_consent");
  });

  it("is done once the consent is uploaded", () => {
    const items = computeChecklist("own_policy", new Set(["drivers_license", "info_consent"]), false, {}, { ...NO_FLAGS, licence_one_side: true });
    expect(blockingKeys(items)).not.toContain("info_consent");
    expect(blockingKeys(items)).not.toContain("drivers_license");
  });

  it("derives the flag from the wizard answer, with the agent's answer winning either way", () => {
    const wizardYes = { collected: { licenceOneSide: true } };
    expect(licenceOneSide(wizardYes, {})).toBe(true);
    expect(licenceOneSide(wizardYes, null)).toBe(true);
    expect(licenceOneSide(wizardYes, { licence_one_side: false })).toBe(false);
    expect(licenceOneSide({ collected: {} }, { licence_one_side: true })).toBe(true);
    expect(licenceOneSide(null, null)).toBe(false);
    expect(claimFlags({ theft: true, summary_json: wizardYes })).toMatchObject({ theft: true, lien: false, licence_one_side: true });
  });
});

describe("no_repair (דו\"ח גלובלי)", () => {
  const REPAIR = ["garage_invoice", "repair_receipt", "car_at_garage"];
  const keys = (items: { key: string }[]) => items.map((i) => i.key);
  const tp = (docs: string[] = [], on = true, hasForm = false) =>
    computeChecklist("third_party_report", new Set(docs), hasForm, {}, { ...NO_FLAGS, no_repair: on });

  it("drops repair items on third_party_report", () => {
    const k = keys(tp());
    for (const r of REPAIR) expect(k).not.toContain(r);
    for (const keep of ["appraiser_report", "assessor_fee_invoice", "assessor_fee_receipt", "demand_form", "bank_details", "no_claim_confirmation"]) {
      expect(k).toContain(keep);
    }
  });

  it("claimFlags reads the no_repair column", () => {
    expect(claimFlags({ no_repair: true }).no_repair).toBe(true);
    expect(claimFlags({}).no_repair).toBe(false);
  });

  it("is ignored on other tracks", () => {
    for (const track of ["own_policy", "third_party_settlement"]) {
      const off = computeChecklist(track, new Set(), false, {}, NO_FLAGS);
      const on = computeChecklist(track, new Set(), false, {}, { ...NO_FLAGS, no_repair: true });
      expect(keys(on)).toEqual(keys(off));
    }
  });

  it("flipping back restores an uploaded invoice as done", () => {
    const inv = tp(["garage_invoice"], false).find((i) => i.key === "garage_invoice");
    expect(inv?.done).toBe(true);
  });

  it("leaves no repair blocker once the other blocking docs are in", () => {
    // Every blocking doc of the repair flow except the repair artefacts themselves.
    const all = tp([], false, true)
      .filter((i) => i.kind === "doc" && i.blocking && !REPAIR.includes(i.key))
      .map((i) => i.docType!);
    expect(tp(all, true, true).some((i) => i.blocking && !i.done)).toBe(false);
  });
});
