import { describe, expect, it } from "vitest";
import type { ClaimData } from "@/lib/formfill/types";
import { SHARED_DOC_TYPES, isShareToken, shareExpiry, shareState, sharedVehicle } from "./share";

const now = new Date("2026-12-05T10:00:00Z");

describe("shareState", () => {
  it("is active until it expires", () => {
    expect(shareState({ expires_at: "2026-12-06T10:00:00Z", revoked_at: null }, now)).toBe("active");
    expect(shareState({ expires_at: "2026-12-05T10:00:00Z", revoked_at: null }, now)).toBe("expired");
  });

  it("stays revoked even when not yet expired", () => {
    expect(shareState({ expires_at: "2026-12-06T10:00:00Z", revoked_at: "2026-12-05T09:00:00Z" }, now)).toBe("revoked");
  });

  it("a new link is active for 30 days", () => {
    const expires_at = shareExpiry(now).toISOString();
    expect(expires_at).toBe("2027-01-04T10:00:00.000Z");
    expect(shareState({ expires_at, revoked_at: null }, now)).toBe("active");
  });
});

describe("isShareToken", () => {
  it("accepts only the database's 48-hex shape", () => {
    expect(isShareToken("a".repeat(48))).toBe(true);
    expect(isShareToken("a".repeat(47))).toBe(false);
    expect(isShareToken("A".repeat(48))).toBe(false);
    expect(isShareToken(`${"a".repeat(47)}%`)).toBe(false);
  });
});

describe("what a share link exposes", () => {
  it("shows car photos only", () => {
    expect([...SHARED_DOC_TYPES]).toEqual(["car_photo"]);
  });

  it("carries the vehicle and nothing about the people", () => {
    const data = {
      vehicle: { plate: " 12-345-67 ", manufacturer: "מאזדה", model: "", year: "2019", odometer: "75000" },
      insured: { first_name: "דנה", id_number: "123456782" },
    } as unknown as ClaimData;
    expect(sharedVehicle(data)).toEqual({ plate: "12-345-67", manufacturer: "מאזדה", model: null, year: "2019" });
    expect(sharedVehicle(null)).toEqual({ plate: null, manufacturer: null, model: null, year: null });
  });
});
