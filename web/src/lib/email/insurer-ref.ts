// The insurer's own numbers on a claim (migration 022): its claim number (מס' תביעה)
// and the policy number (מס' פוליסה). Insurer system mail carries only these, never
// our short id (Shlomo, 2026-12-03: "מכתב דרישת מסמכים 110569813526",
// "261200030296 CRM:0494000011926"), and the same number arrives with and without a
// leading zero. So numbers are compared as digits with leading zeros stripped.

// Shorter than this after normalising is not taken for an insurer number: too easy to
// hit by accident (a year, an amount, a house number).
export const MIN_REF_DIGITS = 6;
// What the clerk may type into either field.
export const MAX_REF_LENGTH = 40;

/** Digits only, leading zeros stripped; null when too short to be an insurer number. */
export function normalizeRef(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "").replace(/^0+/, "");
  return digits.length >= MIN_REF_DIGITS ? digits : null;
}

/** The normalised numbers in a subject. "12-345678" and "12/345678" count as one number. */
export function subjectNumbers(subject: string): string[] {
  const runs = subject.match(/\d+(?:[-/]\d+)*/g) ?? [];
  return [...new Set(runs.map(normalizeRef).filter((n): n is string => n !== null))];
}

export type InsurerRef = {
  claimId: string;
  claimNumber: string | null;
  policyNumber: string | null;
  // A closed claim still owns its claim number, but not its policy number: the next
  // accident on the same policy is a new claim (see claimByInsurerNumber).
  closed: boolean;
};

// The one claim whose stored insurer number the subject carries, or null. The same
// one-claim rule as the short id: numbers that point at two claims are not trusted.
// A claim number names one insurer claim. A policy number does not: the same client's
// next accident is on the same policy, so it counts only on open claims, and a new
// claim whose number is not yet entered can still be misfiled on an older open one —
// undone from the claim like any other match (DELETE /api/emails/[id]/assign).
export function claimByInsurerNumber(subject: string, refs: InsurerRef[]): string | null {
  const numbers = new Set(subjectNumbers(subject));
  if (!numbers.size) return null;
  const has = (raw: string | null) => {
    const n = normalizeRef(raw);
    return n !== null && numbers.has(n);
  };
  const hits = new Set(
    refs.filter((r) => has(r.claimNumber) || (!r.closed && has(r.policyNumber))).map((r) => r.claimId),
  );
  return hits.size === 1 ? [...hits][0] : null;
}

// "מס' תביעה", "מספר התביעה", "תביעה מס.", "מס׳ הפוליסה" … followed by the number.
// A few insurers prefix letters (weSure: "מס' תביעה -AI00125398000100"); they are kept
// as written and dropped when matching (normalizeRef).
const NO = `מס(?:פר|['׳"’.])?`;
const NUMBER = String.raw`\s*[:#-]?\s*([A-Za-z]{0,3}\d[\d/-]*\d)`;
// "נפתחה תביעה 7426000030052" (Hachshara) names the number with no "מס'". Bare, only a
// long number counts: 9+ digits is past any plate (7–8) and any year or amount.
const BARE_CLAIM = String.raw`ה?תביעה\s*[:#-]?\s*([A-Za-z]{0,3}\d{9,})(?![\d/-])`;
const LABELLED = {
  claim: new RegExp(`(?:${NO}\\s*ה?תביעה|ה?תביעה\\s*${NO})${NUMBER}|${BARE_CLAIM}`, "g"),
  policy: new RegExp(`(?:${NO}\\s*ה?פוליסה|ה?פוליסה\\s*${NO})${NUMBER}`, "g"),
} as const;

export type RefKind = keyof typeof LABELLED;

/**
 * The number an insurer's mail states for this kind ("מס' התביעה 0261200030296"), as
 * written, when the texts state exactly one (leading zeros aside). Null when none, or
 * when they disagree: never a guess between two. The cockpit card offers it; ingest
 * stores it unasked only for insurer mail it filed itself (saveStatedNumber).
 */
export function statedRef(texts: (string | null | undefined)[], kind: RefKind): string | null {
  const found = new Map<string, string>();
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(LABELLED[kind])) {
      const raw = m[1] ?? m[2]; // labelled, or the bare claim form
      const n = normalizeRef(raw);
      if (n && !found.has(n)) found.set(n, raw);
    }
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

export type RefsPatch = { insurer_claim_number?: string | null; insurer_policy_number?: string | null };

export const REF_LABEL = {
  insurer_claim_number: "מס' תביעה אצל המבטחת",
  insurer_policy_number: "מס' פוליסה",
} as const;

// Pure planner behind PATCH /api/claims/[id]/insurer-numbers. Only the keys present
// are touched; "" or null clears a field. Kept as typed — matching normalises.
export function planRefsUpdate(body: unknown): { error: string } | { update: RefsPatch } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "גוף הבקשה אינו תקין" };
  }
  const update: RefsPatch = {};
  for (const key of ["insurer_claim_number", "insurer_policy_number"] as const) {
    if (!(key in body)) continue;
    const raw = (body as Record<string, unknown>)[key];
    if (raw === null || raw === undefined) {
      update[key] = null;
      continue;
    }
    if (typeof raw !== "string") return { error: `${REF_LABEL[key]}: ערך לא תקין` };
    const value = raw.trim();
    if (value.length > MAX_REF_LENGTH) return { error: `${REF_LABEL[key]}: ארוך מדי` };
    if (value && !normalizeRef(value)) {
      return { error: `${REF_LABEL[key]}: נדרשות לפחות ${MIN_REF_DIGITS} ספרות` };
    }
    update[key] = value || null;
  }
  if (!Object.keys(update).length) return { error: "אין שדות לעדכון" };
  return { update };
}
