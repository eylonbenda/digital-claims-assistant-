import { describe, expect, it } from "vitest";
import { STEPS, docsSatisfied, firstIncompleteKey, isStepKey, visibleSteps } from "./steps";
import type { State } from "@/lib/collection/claim-state";

const BASE: State = {
  consent: false,
  injuries: null,
  policyInsurer: "",
  insuranceType: "",
  insured: { first_name: "", last_name: "", id_number: "", mobile: "", city: "" },
  driver: { isInsured: null, first_name: "", last_name: "", id_number: "", license_number: "", relation_to_insured: "" },
  vehicle: { plate: "", manufacturer: "", year: "" },
  accident: { date: "", time: "", location: "", description: "" },
  fault: null,
  thirdParty: { present: null, name: "", phone: "", plate: "", insurer: "" },
  declaration: { data_consent: false, poa_third_party: false, signed_date: "" },
  documents: [],
};

describe("step registry", () => {
  it("orders tap chapter before typing chapter", () => {
    const keys = STEPS.map((s) => s.key);
    expect(keys).toEqual([
      "intro", "injuries", "driver_who", "fault", "tp_present",
      "vehicle", "insured", "driver_details", "tp_details",
      "when_where", "damage", "description", "documents", "summary",
    ]);
  });

  it("skips driver_details when the insured drove, keeps it otherwise", () => {
    const insuredDrove: State = { ...BASE, driver: { ...BASE.driver, isInsured: true } };
    expect(visibleSteps(insuredDrove).map((s) => s.key)).not.toContain("driver_details");
    const otherDrove: State = { ...BASE, driver: { ...BASE.driver, isInsured: false } };
    expect(visibleSteps(otherDrove).map((s) => s.key)).toContain("driver_details");
  });

  it("skips tp_details when no third party", () => {
    const noTp: State = { ...BASE, thirdParty: { ...BASE.thirdParty, present: false } };
    expect(visibleSteps(noTp).map((s) => s.key)).not.toContain("tp_details");
  });

  it("firstIncompleteKey walks the visible order", () => {
    expect(firstIncompleteKey(BASE)).toBe("intro");
    const consented: State = { ...BASE, consent: true };
    expect(firstIncompleteKey(consented)).toBe("injuries");
    const quickDone: State = {
      ...consented,
      injuries: false,
      fault: "third_party",
      driver: { ...BASE.driver, isInsured: true },
      thirdParty: { ...BASE.thirdParty, present: false },
    };
    expect(firstIncompleteKey(quickDone)).toBe("vehicle");
  });

  it("stops at documents when the required uploads are still owed", () => {
    const full: State = {
      ...BASE,
      consent: true,
      injuries: false,
      fault: "me",
      policyInsurer: "harel",
      insuranceType: "comprehensive",
      insured: { first_name: "א", last_name: "ב", id_number: "1", mobile: "05", city: "ת״א" },
      driver: { ...BASE.driver, isInsured: true },
      vehicle: { plate: "1234567", manufacturer: "טויוטה", year: "2020" },
      accident: { date: "2026-08-01", time: "10:00", location: "איילון", description: "פגיעה מאחור" },
      damage: { areas: ["rear"], hasMore: false, moreAreas: [] },
      thirdParty: { ...BASE.thirdParty, present: false },
    };
    // Everything typed, but no licence/registration yet — resume must land on
    // documents rather than skipping to summary and submitting past the requirement.
    expect(firstIncompleteKey(full)).toBe("documents");
    // Satisfy them (licence both sides, registration deferred) → falls through.
    expect(
      firstIncompleteKey({
        ...full,
        documents: [
          { localId: "1", type: "drivers_license", name: "a.jpg", status: "done" },
          { localId: "2", type: "drivers_license", name: "b.jpg", status: "done" },
        ],
        docsDeferred: { vehicle_reg: true },
      }),
    ).toBe("summary");
    // One side only is not enough.
    expect(
      firstIncompleteKey({
        ...full,
        documents: [{ localId: "1", type: "drivers_license", name: "a.jpg", status: "done" }],
        docsDeferred: { vehicle_reg: true },
      }),
    ).toBe("documents");
  });

  it("driver_details.isComplete requires first/last/id, not just some", () => {
    const step = STEPS.find((s) => s.key === "driver_details")!;
    const missingFirstName: State = {
      ...BASE,
      driver: { ...BASE.driver, isInsured: false, first_name: "", last_name: "כהן", id_number: "123456789" },
    };
    expect(step.isComplete(missingFirstName)).toBe(false);
    const filled: State = {
      ...BASE,
      driver: { ...BASE.driver, isInsured: false, first_name: "דני", last_name: "כהן", id_number: "123456789" },
    };
    expect(step.isComplete(filled)).toBe(true);
  });

  it("driver_who completes and skips driver_details when the car was parked", () => {
    const parked: State = { ...BASE, driver: { ...BASE.driver, parked: true } };
    const who = STEPS.find((s) => s.key === "driver_who")!;
    expect(who.isComplete(parked)).toBe(true);
    expect(visibleSteps(parked).map((s) => s.key)).not.toContain("driver_details");
  });

  it("tp_details.isComplete passes on details_unknown even with empty fields", () => {
    const step = STEPS.find((s) => s.key === "tp_details")!;
    const hitAndRun: State = {
      ...BASE,
      thirdParty: { ...BASE.thirdParty, present: true, details_unknown: true },
    };
    expect(step.isComplete(hitAndRun)).toBe(true);
  });

  it("tp_details.isComplete requires only the plate — name and insurer are optional", () => {
    const step = STEPS.find((s) => s.key === "tp_details")!;
    const noPlate: State = {
      ...BASE,
      thirdParty: { ...BASE.thirdParty, present: true, name: "יוסי לוי", plate: " ", insurer: "הראל" },
    };
    expect(step.isComplete(noPlate)).toBe(false);
    const plateOnly: State = {
      ...BASE,
      thirdParty: { ...BASE.thirdParty, present: true, name: "", plate: "1234567", insurer: "" },
    };
    expect(step.isComplete(plateOnly)).toBe(true);
  });

  it("when_where completes on date + time; the place is optional", () => {
    const step = STEPS.find((s) => s.key === "when_where")!;
    expect(step.isComplete({ ...BASE, accident: { ...BASE.accident, date: "2026-11-01", time: "09:00" } })).toBe(true);
    expect(step.isComplete({ ...BASE, accident: { ...BASE.accident, date: "2026-11-01" } })).toBe(false);
  });

  it("damage completes on areas + an answered follow-up, or on 'not sure'", () => {
    const step = STEPS.find((s) => s.key === "damage")!;
    const d = (damage: State["damage"]) => step.isComplete({ ...BASE, damage });
    expect(d(undefined)).toBe(false);
    expect(d({ areas: [], hasMore: null, moreAreas: [] })).toBe(false);
    expect(d({ areas: ["front", "right"], hasMore: null, moreAreas: [] })).toBe(false);
    expect(d({ areas: ["front", "right"], hasMore: false, moreAreas: [] })).toBe(true);
    expect(d({ areas: ["front"], hasMore: true, moreAreas: [] })).toBe(false);
    expect(d({ areas: ["front"], hasMore: true, moreAreas: ["rear"] })).toBe(true);
    expect(d({ areas: [], unsure: true, hasMore: null, moreAreas: [] })).toBe(true);
  });

  it("tp_details.isComplete holds on a blank extra vehicle until filled, unknown, or removed", () => {
    const step = STEPS.find((s) => s.key === "tp_details")!;
    const first = { ...BASE.thirdParty, present: true, name: "יוסי לוי", plate: "1234567", insurer: "הראל" };
    const blank = { name: "", phone: "", plate: "", insurer: "" };
    expect(step.isComplete({ ...BASE, thirdParty: first, extraThirdParties: [blank] })).toBe(false);
    expect(step.isComplete({ ...BASE, thirdParty: first, extraThirdParties: [{ ...blank, details_unknown: true }] })).toBe(true);
    expect(
      step.isComplete({ ...BASE, thirdParty: first, extraThirdParties: [{ name: "גל", phone: "", plate: "7654321", insurer: "כלל" }] }),
    ).toBe(true);
    expect(step.isComplete({ ...BASE, thirdParty: first, extraThirdParties: [] })).toBe(true);
  });

  it("isStepKey guards strings", () => {
    expect(isStepKey("vehicle")).toBe(true);
    expect(isStepKey("no_such")).toBe(false);
    expect(isStepKey(4)).toBe(false);
  });
});

describe("required documents (pilot 2026-09-27)", () => {
  let n = 0;
  const doc = (type: "drivers_license" | "vehicle_reg" | "car_photo", status: "done" | "uploading" | "error" = "done") =>
    ({ localId: `${type}-${status}-${++n}`, type, name: "f.jpg", status }) as const;
  // Both sides of the licence — the requirement since 2026-09-29.
  const licence2 = () => [doc("drivers_license"), doc("drivers_license")];

  it("is not satisfied by an empty documents list", () => {
    expect(docsSatisfied(BASE)).toBe(false);
  });

  it("needs both the licence and the registration, not just one", () => {
    expect(docsSatisfied({ ...BASE, documents: licence2() })).toBe(false);
    expect(docsSatisfied({ ...BASE, documents: [doc("vehicle_reg")] })).toBe(false);
    expect(docsSatisfied({ ...BASE, documents: [...licence2(), doc("vehicle_reg")] })).toBe(true);
  });

  it("ignores car photos, which stay optional", () => {
    expect(docsSatisfied({ ...BASE, documents: [doc("car_photo")] })).toBe(false);
    expect(
      docsSatisfied({ ...BASE, documents: [...licence2(), doc("vehicle_reg"), doc("car_photo")] }),
    ).toBe(true);
  });

  it("does not count an upload that never finished", () => {
    expect(
      docsSatisfied({
        ...BASE,
        documents: [doc("drivers_license"), doc("drivers_license", "uploading"), doc("vehicle_reg")],
      }),
    ).toBe(false);
    expect(
      docsSatisfied({
        ...BASE,
        documents: [doc("drivers_license"), doc("drivers_license", "error"), doc("vehicle_reg")],
      }),
    ).toBe(false);
  });

  // R2: every mandatory field needs an escape hatch, or real clients get stuck.
  it("accepts an explicit deferral in place of an upload", () => {
    expect(docsSatisfied({ ...BASE, docsDeferred: { drivers_license: true, vehicle_reg: true } })).toBe(true);
    expect(
      docsSatisfied({ ...BASE, documents: [doc("vehicle_reg")], docsDeferred: { drivers_license: true } }),
    ).toBe(true);
    // Only one side photographed — the escape hatch still has to work, or a client
    // whose licence back is unreadable is stuck.
    expect(
      docsSatisfied({
        ...BASE,
        documents: [doc("drivers_license"), doc("vehicle_reg")],
        docsDeferred: { drivers_license: true },
      }),
    ).toBe(true);
  });

  it("treats a false or absent deferral as unsatisfied", () => {
    expect(docsSatisfied({ ...BASE, docsDeferred: { drivers_license: false, vehicle_reg: true } })).toBe(false);
    expect(docsSatisfied({ ...BASE, docsDeferred: { vehicle_reg: true } })).toBe(false);
  });

  // Product call (2026-09-29): the licence is asked for on a parked car too — the
  // insurer wants the policyholder's licence either way, and the escape hatch means
  // asking can never hard-block the claimant.
  it("still requires the licence when the car was hit while parked", () => {
    const parked: State = { ...BASE, driver: { ...BASE.driver, parked: true } };
    expect(docsSatisfied({ ...parked, documents: [doc("vehicle_reg")] })).toBe(false);
    expect(docsSatisfied({ ...parked, documents: [...licence2(), doc("vehicle_reg")] })).toBe(true);
  });

  it("lets a parked-car claimant defer the licence like anyone else", () => {
    const parked: State = { ...BASE, driver: { ...BASE.driver, parked: true } };
    expect(
      docsSatisfied({
        ...parked,
        documents: [doc("vehicle_reg")],
        docsDeferred: { drivers_license: true },
      }),
    ).toBe(true);
  });

  it("keeps requiring the licence when somebody was driving", () => {
    const driven: State = { ...BASE, driver: { ...BASE.driver, parked: false, isInsured: false } };
    expect(docsSatisfied({ ...driven, documents: [doc("vehicle_reg")] })).toBe(false);
    expect(docsSatisfied({ ...driven, documents: [...licence2(), doc("vehicle_reg")] })).toBe(true);
  });

  it("accepts one licence image once the claimant marks the licence one-sided", () => {
    const oneSide = [doc("drivers_license"), doc("vehicle_reg")];
    expect(docsSatisfied({ ...BASE, documents: oneSide })).toBe(false);
    expect(docsSatisfied({ ...BASE, documents: oneSide, licenceOneSide: true })).toBe(true);
    // Still needs the one image — the tick is not a deferral.
    expect(docsSatisfied({ ...BASE, documents: [doc("vehicle_reg")], licenceOneSide: true })).toBe(false);
  });

  it("the documents step in the registry uses that rule", () => {
    const step = STEPS.find((s) => s.key === "documents")!;
    expect(step.isComplete(BASE)).toBe(false);
    expect(step.isComplete({ ...BASE, docsDeferred: { drivers_license: true, vehicle_reg: true } })).toBe(true);
  });
});
