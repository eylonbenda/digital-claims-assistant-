import { describe, expect, it } from "vitest";
import { AGENT_DOC_TYPES } from "./agent-doc-types";
import { CLASSIFY_LABELS, DOC_OPTIONS, docLabel } from "./doc-labels";

describe("DOC_OPTIONS", () => {
  it("offers the two licences, so an updated one can be uploaded by hand (and replace the old)", () => {
    const types = DOC_OPTIONS.map((o) => o.type);
    expect(types).toContain("vehicle_reg");
    expect(types).toContain("drivers_license");
  });

  it("every option is a type the agent upload route accepts", () => {
    for (const o of DOC_OPTIONS) expect(AGENT_DOC_TYPES.has(o.type), o.type).toBe(true);
  });

  it("keeps the appraiser report first (the dialog's default) and other last", () => {
    expect(DOC_OPTIONS[0].type).toBe("appraiser_report");
    expect(DOC_OPTIONS.at(-1)!.type).toBe("other");
  });
});

describe("CLASSIFY_LABELS", () => {
  it("lists each type once, with other last", () => {
    const types = CLASSIFY_LABELS.map((o) => o.type);
    expect(new Set(types).size).toBe(types.length);
    expect(types.at(-1)).toBe("other");
  });

  it("labels the licences", () => {
    expect(docLabel("vehicle_reg")).toBe("רישיון רכב");
    expect(docLabel("drivers_license")).toBe("רישיון נהיגה");
  });
});
