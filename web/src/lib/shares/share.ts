// The appraiser share link (/s/<token>, migration 020): what it may show, how long
// it lives, and whether a stored link is still good. Spec: docs/garage-photo-intake.md.
import type { ClaimData } from "@/lib/formfill/types";

export const SHARE_TTL_DAYS = 30;

/**
 * The only document types an outside party sees through a share link. Everything
 * else on the claim — ID card, driver's licence, policy papers — stays private.
 * Widening this list widens what leaves the business: decide it, don't drift into it.
 */
export const SHARED_DOC_TYPES = ["car_photo"] as const;

/** What the appraiser files back through the link. */
export const SHARE_UPLOAD_TYPE = "appraiser_report";

/** Reports one link accepts; the link is unauthenticated, so the count is bounded. */
export const SHARE_MAX_UPLOADS = 10;

export const EV_SHARE_REPORT = "share_report_uploaded";

const TOKEN = /^[0-9a-f]{48}$/;
/** Shape check before the token reaches the database. */
export const isShareToken = (token: string) => TOKEN.test(token);

export function shareExpiry(now: Date): Date {
  return new Date(now.getTime() + SHARE_TTL_DAYS * 24 * 60 * 60 * 1000);
}

export type ShareState = "active" | "expired" | "revoked";

export function shareState(
  share: { expires_at: string; revoked_at: string | null },
  now: Date,
): ShareState {
  if (share.revoked_at) return "revoked";
  return new Date(share.expires_at).getTime() > now.getTime() ? "active" : "expired";
}

export type SharedVehicle = { plate: string | null; manufacturer: string | null; model: string | null; year: string | null };

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The vehicle fields the link shows — never the owner, the driver or the policy. */
export function sharedVehicle(data: ClaimData | null): SharedVehicle {
  const v = data?.vehicle;
  return {
    plate: text(v?.plate),
    manufacturer: text(v?.manufacturer),
    model: text(v?.model),
    year: text(v?.year),
  };
}

export const shareUrl = (origin: string, token: string) => `${origin}/s/${token}`;
