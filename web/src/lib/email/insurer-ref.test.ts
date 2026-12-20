import { describe, expect, it } from "vitest";
import {
  claimByInsurerNumber, normalizeRef, planRefsUpdate, statedRef, subjectNumbers, type InsurerRef,
} from "./insurer-ref";

const A = "6e7e3dc4-f538-4a26-8f2c-60b05adf6f75";
const B = "0295502a-74c5-4ebb-b217-0c4857487fed";
const ref = (claimId: string, over: Partial<InsurerRef> = {}): InsurerRef => ({
  claimId, claimNumber: null, policyNumber: null, closed: false, ...over,
});

// The three Shlomo subjects that landed unmatched, 2026-12-03 to 06.
const DEMAND = "מכתב דרישת מסמכים 110569813526";
const GUIDANCE = "הנחיות והודעות הליך בירור ויישוב התביעה מס' הפוליסה 110569813526 מס' התביעה 0261200030296";
const HESDER = "261200030296 CRM:0494000011926";

describe("normalizeRef / subjectNumbers", () => {
  it("compares digits with leading zeros stripped", () => {
    expect(normalizeRef("0261200030296")).toBe(normalizeRef("261200030296"));
    expect(normalizeRef(" 26-1200030296 ")).toBe("261200030296");
  });

  it("ignores numbers too short to be an insurer number", () => {
    expect(normalizeRef("2026")).toBeNull();
    expect(normalizeRef("000123")).toBeNull();
    expect(normalizeRef("")).toBeNull();
    expect(normalizeRef(null)).toBeNull();
  });

  it("takes every number in a subject, CRM-prefixed ones included", () => {
    expect(subjectNumbers(HESDER)).toEqual(["261200030296", "494000011926"]);
    expect(subjectNumbers("תביעה 12-345678 מיום 3/12")).toEqual(["12345678"]);
  });
});

describe("claimByInsurerNumber", () => {
  it("files each real Shlomo subject on the claim holding the number", () => {
    const refs = [ref(A, { claimNumber: "0261200030296", policyNumber: "110569813526" }), ref(B)];
    expect(claimByInsurerNumber(DEMAND, refs)).toBe(A);
    expect(claimByInsurerNumber(GUIDANCE, refs)).toBe(A);
    // Stored with the leading zero, sent without it.
    expect(claimByInsurerNumber(HESDER, refs)).toBe(A);
  });

  it("does not trust a number two claims hold", () => {
    const refs = [ref(A, { claimNumber: "261200030296" }), ref(B, { claimNumber: "0261200030296" })];
    expect(claimByInsurerNumber(HESDER, refs)).toBeNull();
  });

  it("does not trust a subject whose numbers point at two claims", () => {
    const refs = [ref(A, { policyNumber: "110569813526" }), ref(B, { claimNumber: "0261200030296" })];
    expect(claimByInsurerNumber(GUIDANCE, refs)).toBeNull();
  });

  it("still files on a closed claim by its claim number, but not by its policy number", () => {
    const closed = ref(A, { claimNumber: "0261200030296", policyNumber: "110569813526", closed: true });
    expect(claimByInsurerNumber(HESDER, [closed])).toBe(A);
    expect(claimByInsurerNumber(DEMAND, [closed])).toBeNull();
  });

  it("returns null with no numbers stored, or none in the subject", () => {
    expect(claimByInsurerNumber(HESDER, [ref(A)])).toBeNull();
    expect(claimByInsurerNumber("עדכון", [ref(A, { claimNumber: "0261200030296" })])).toBeNull();
  });

  it("never matches on a part of a number", () => {
    expect(claimByInsurerNumber("ref 1261200030296", [ref(A, { claimNumber: "261200030296" })])).toBeNull();
  });
});

describe("statedRef", () => {
  it("reads the labelled claim and policy number from an insurer subject, as written", () => {
    expect(statedRef([GUIDANCE], "claim")).toBe("0261200030296");
    expect(statedRef([GUIDANCE], "policy")).toBe("110569813526");
  });

  it("knows the common spellings", () => {
    expect(statedRef(["מספר תביעה: 123456789"], "claim")).toBe("123456789");
    expect(statedRef(["תביעה מס׳ 123456789"], "claim")).toBe("123456789");
    expect(statedRef(["בתביעה מס. 12-3456789 שבנדון"], "claim")).toBe("12-3456789");
  });

  it("takes no unlabelled number", () => {
    expect(statedRef([DEMAND, HESDER], "claim")).toBeNull();
    expect(statedRef([DEMAND], "policy")).toBeNull();
  });

  it("proposes nothing when the mail states two different numbers", () => {
    expect(statedRef(["מס' תביעה 123456789", "מס' תביעה 987654321"], "claim")).toBeNull();
    // The same number with and without a leading zero is one number.
    expect(statedRef(["מס' תביעה 0123456789", "מס' תביעה 123456789", null], "claim")).toBe("0123456789");
  });
});

describe("planRefsUpdate", () => {
  it("keeps the number as typed, trimmed", () => {
    expect(planRefsUpdate({ insurer_claim_number: " 0261200030296 " })).toEqual({
      update: { insurer_claim_number: "0261200030296" },
    });
  });

  it("clears a field with an empty string or null", () => {
    expect(planRefsUpdate({ insurer_claim_number: "", insurer_policy_number: null })).toEqual({
      update: { insurer_claim_number: null, insurer_policy_number: null },
    });
  });

  it("rejects what could never match, and bad bodies", () => {
    expect(planRefsUpdate({ insurer_claim_number: "12" })).toHaveProperty("error");
    expect(planRefsUpdate({ insurer_claim_number: "1".repeat(41) })).toHaveProperty("error");
    expect(planRefsUpdate({ insurer_claim_number: 123456 })).toHaveProperty("error");
    expect(planRefsUpdate({})).toHaveProperty("error");
    expect(planRefsUpdate(null)).toHaveProperty("error");
  });
});

describe("statedRef — insurers' own wordings", () => {
  it("reads Hachshara's bare 'נפתחה תביעה <number>'", () => {
    expect(statedRef(["נפתחה תביעה 7426000030052"], "claim")).toBe("7426000030052");
  });

  it("keeps a letter prefix as written (weSure)", () => {
    expect(statedRef(["שלום רב, מס' תביעה -AI00125398000100 נפתח תיק לשמאי"], "claim")).toBe("AI00125398000100");
  });

  it("does not take a plate or a year after a bare 'תביעה'", () => {
    expect(statedRef(["תביעה 29424804"], "claim")).toBeNull();
    expect(statedRef(["תביעה 2026"], "claim")).toBeNull();
    expect(statedRef(["תביעה 294-24-804"], "claim")).toBeNull();
  });

  it("the labelled and bare forms of the same number agree", () => {
    expect(statedRef(["נפתחה תביעה 7426000030052", "מס' תביעה: 7426000030052"], "claim")).toBe("7426000030052");
  });
});
