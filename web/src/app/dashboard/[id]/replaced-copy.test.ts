import { describe, expect, it } from "vitest";
import { replacedLabel } from "./replaced-copy";

describe("replacedLabel", () => {
  it("names the replaced document type", () => {
    expect(replacedLabel("vehicle_reg")).toBe("החליף את רישיון רכב הקודם");
  });
});
