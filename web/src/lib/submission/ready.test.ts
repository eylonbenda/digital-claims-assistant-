import { describe, expect, it } from "vitest";
import type { ComputedItem } from "@/lib/claims/checklist";
import { isReadyToSend } from "./ready";

const item = (over: Partial<ComputedItem>): ComputedItem => ({
  key: "vehicle_reg", label: "רישיון רכב", kind: "doc", mandatory: true, blocking: true, section: "base", done: true, ...over,
});
const ready = (over: Partial<Parameters<typeof isReadyToSend>[0]> = {}) =>
  isReadyToSend({ claimType: "own_policy", handlingEffective: null, checklist: [item({})], ...over });

describe("isReadyToSend", () => {
  it("every blocking item is done", () => expect(ready()).toBe(true));
  it("not while the track is unknown", () => expect(ready({ claimType: "unknown" })).toBe(false));
  it("not once the claim was sent", () => expect(ready({ handlingEffective: "sent" })).toBe(false));
  it("not with a blocking document or form missing", () => {
    expect(ready({ checklist: [item({}), item({ done: false })] })).toBe(false);
    expect(ready({ checklist: [item({ kind: "form", done: false })] })).toBe(false);
  });
  it("a missing document that does not block is fine", () =>
    expect(ready({ checklist: [item({ blocking: false, done: false })] })).toBe(true));
  it("an open blocking milestone is fine", () =>
    expect(ready({
      claimType: "third_party_settlement",
      checklist: [item({}), item({ key: "route_approved", kind: "milestone", section: "milestone", done: false })],
    })).toBe(true));
});
