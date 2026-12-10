import { describe, expect, it } from "vitest";
import { formatPlate, isIntakeToken, matchByPlate, normalizePlate, parseIntakePlate } from "./intake";

describe("parseIntakePlate", () => {
  it("keeps the digits of a plausible plate", () => {
    expect(parseIntakePlate("12-345-67")).toBe("1234567");
    expect(parseIntakePlate(" 123 45 678 ")).toBe("12345678");
    expect(parseIntakePlate("12345")).toBe("12345");
  });

  it("refuses letters, too few or too many digits, and non-strings", () => {
    expect(parseIntakePlate("12-345-6א")).toBeNull();
    expect(parseIntakePlate("1234")).toBeNull();
    expect(parseIntakePlate("123456789")).toBeNull();
    expect(parseIntakePlate(1234567)).toBeNull();
    expect(parseIntakePlate("")).toBeNull();
  });
});

describe("formatPlate", () => {
  it("dashes 7- and 8-digit plates the way they are printed", () => {
    expect(formatPlate("1234567")).toBe("12-345-67");
    expect(formatPlate("12345678")).toBe("123-45-678");
    expect(formatPlate("12345")).toBe("12345");
  });
});

describe("matchByPlate", () => {
  const c = (id: string, created_at: string, ...plates: (string | null)[]) => ({ id, created_at, plates });

  it("matches across formatting and any of the claim's plates", () => {
    const claims = [c("a", "2026-12-01", null, "12-345-67"), c("b", "2026-12-02", "9999999")];
    expect(matchByPlate(claims, "1234567")).toBe("a");
  });

  it("prefers the newest claim when several carry the plate", () => {
    const claims = [c("old", "2026-11-01", "1234567"), c("new", "2026-12-01", null, null, "12 345 67")];
    expect(matchByPlate(claims, "12-345-67")).toBe("new");
  });

  it("finds nothing for an unknown or empty plate", () => {
    expect(matchByPlate([c("a", "2026-12-01", "1234567")], "7654321")).toBeNull();
    expect(matchByPlate([c("a", "2026-12-01", "")], "")).toBeNull();
  });
});

describe("tokens and digits", () => {
  it("accepts only the 48-hex token shape", () => {
    expect(isIntakeToken("0f".repeat(24))).toBe(true);
    expect(isIntakeToken("0F".repeat(24))).toBe(false);
    expect(isIntakeToken("0f".repeat(23))).toBe(false);
  });

  it("normalizePlate tolerates null", () => {
    expect(normalizePlate(null)).toBe("");
  });
});
