import { describe, expect, it } from "vitest";
import { monthLabel, monthOf, monthRange, parseMonth, shiftMonth } from "./month";

describe("month helpers", () => {
  it("reads the month on Israel's clock, not UTC's", () => {
    // 23:30 UTC on Nov 30 is already Dec 1 in Israel (UTC+2).
    expect(monthOf(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12");
    expect(monthOf(new Date("2026-11-30T21:30:00Z"))).toBe("2026-11");
  });

  it("cuts months at midnight Israel time, in winter and summer", () => {
    expect(new Date(monthRange("2026-12").start).toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(new Date(monthRange("2026-12").end).toISOString()).toBe("2026-12-31T22:00:00.000Z");
    // Summer time (UTC+3).
    expect(new Date(monthRange("2026-07").start).toISOString()).toBe("2026-06-30T21:00:00.000Z");
  });

  it("shifts across years", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  });

  it("accepts only YYYY-MM", () => {
    expect(parseMonth("2026-12")).toBe("2026-12");
    expect(parseMonth("2026-13")).toBeNull();
    expect(parseMonth("2026-1")).toBeNull();
    expect(parseMonth(["2026-12"])).toBeNull();
    expect(parseMonth(undefined)).toBeNull();
  });

  it("names the month in Hebrew", () => {
    expect(monthLabel("2026-12")).toContain("2026");
    expect(monthLabel("2026-12")).toContain("דצמבר");
  });
});
