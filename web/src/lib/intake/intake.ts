// Garage photo intake (migration 023): the rules the capture link and the clerk's
// confirm step share. Spec: docs/garage-photo-intake.md (Part B).

/** New claims one capture link may open in 24h — bounds a leaked link. */
export const MAX_INTAKES_PER_DAY = 40;
/** Car photos one claim may receive through the capture link. */
export const MAX_INTAKE_PHOTOS = 60;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const INVALID_LINK = "הקישור אינו תקף. בקשו מהמשרד קישור חדש.";

export const EV_INTAKE = "intake_received";
export const EV_INTAKE_CONFIRMED = "intake_confirmed";
export const EV_INTAKE_MERGED = "intake_merged";

const TOKEN = /^[0-9a-f]{48}$/;
export const isIntakeToken = (token: string) => TOKEN.test(token);

/** Digits only: "12-345-67" and "1234567" are the same car. */
export const normalizePlate = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");

/**
 * The capture screen accepts 5–8 digits with dashes or spaces — what an Israeli
 * plate looks like. Unlike the wizard's gentle warning this is a gate: a typo here
 * opens a stray claim.
 */
export function parseIntakePlate(value: unknown): string | null {
  if (typeof value !== "string" || /[^\d\s-]/.test(value.trim())) return null;
  const digits = normalizePlate(value);
  return digits.length >= 5 && digits.length <= 8 ? digits : null;
}

/** "1234567" → "12-345-67", "12345678" → "123-45-678"; anything else as is. */
export function formatPlate(digits: string): string {
  if (digits.length === 7) return `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5)}`;
  if (digits.length === 8) return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
  return digits;
}

export type PlateCandidate = {
  id: string;
  created_at: string;
  plates: (string | null | undefined)[]; // claims.plate + the wizard's + the clerk's edit
};

/** The newest open claim carrying this plate, or null. */
export function matchByPlate(candidates: PlateCandidate[], plate: string): string | null {
  const want = normalizePlate(plate);
  if (!want) return null;
  const hits = candidates.filter((c) => c.plates.some((p) => normalizePlate(p) === want));
  hits.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return hits[0]?.id ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The photo ids a capture session asks to share: 1–MAX_INTAKE_PHOTOS distinct uuids, or null. */
export function parseDocIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_INTAKE_PHOTOS) return null;
  if (!value.every((v) => typeof v === "string" && UUID.test(v))) return null;
  return [...new Set(value as string[])];
}

export const intakeUrl = (origin: string, token: string) => `${origin}/i/${token}`;
