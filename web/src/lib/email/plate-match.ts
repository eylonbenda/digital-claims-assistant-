import { addressOf } from "./classify";
import { INSURER_DIRECTORY } from "@/lib/submission/directory";

// The first message an insurer sends about a claim carries none of our markers: not
// the short id, not a thread, and its own claim number is not stored on the claim
// yet ("נפתחה תביעה 7426000030052", Hachshara, 2026-12-09). It does carry the car's
// plate. A plate alone is not trusted — the same car is on several claims (ours and a
// third party's, an older accident) — so it counts only together with the insurer:
// the sender's domain must be one the claim is with, and exactly one open claim of
// the business may fit. Two fits, or none, leave the message for the clerk.

// Public mail services: a domain shared by everyone tells nothing about an insurer.
const PUBLIC_MAIL = new Set([
  "gmail.com", "googlemail.com", "walla.co.il", "walla.com", "hotmail.com", "outlook.com",
  "live.com", "yahoo.com", "icloud.com", "me.com", "012.net.il", "bezeqint.net",
  "netvision.net.il", "zahav.net.il",
]);

export type PlateClaim = {
  claimId: string;
  // Every plate on the claim: the client's car, the garage's typed plate, third parties.
  plates: (string | null)[];
  // Mail domains of the insurers the claim is with (see insurerDomainsOf, sentDomains).
  domains: string[];
};

const digits = (s: string) => s.replace(/\D/g, "");
const ISO_DATE = /^\d{4}-\d{1,2}-\d{1,2}$/;
const DMY_DATE = /^\d{1,2}-\d{1,2}-\d{4}$/;

/** The plate-shaped numbers (7 or 8 digits, dashes allowed: "294-24-804") in the texts. */
export function platesIn(texts: (string | null | undefined)[]): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    // A run of digits and dashes that is not glued to letters or other digits
    // ("AI00125398000100" is an insurer number, not a plate).
    for (const m of text.matchAll(/(?<![\p{L}\d-])\d[\d-]*\d(?![\p{L}\d-])/gu)) {
      const run = m[0];
      if (ISO_DATE.test(run) || DMY_DATE.test(run)) continue;
      const d = digits(run);
      if (d.length === 7 || d.length === 8) found.add(d);
    }
  }
  return [...found];
}

/** The lower-cased domain of an address or a "Name <address>" header; "" when none. */
export function domainOf(address: string): string {
  const bare = addressOf(address);
  const at = bare.lastIndexOf("@");
  return at < 0 ? "" : bare.slice(at + 1);
}

/**
 * The mail domains of the insurers named on a claim. Accepts a directory key
 * ("hachshara") or its Hebrew label ("הכשרה"); anything else contributes nothing.
 */
export function insurerDomainsOf(values: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    const value = v?.trim();
    if (!value) continue;
    const entry = INSURER_DIRECTORY[value] ?? Object.values(INSURER_DIRECTORY).find((e) => e.label === value);
    for (const d of entry?.domains ?? []) out.add(d.toLowerCase());
  }
  return [...out];
}

/** The domains a claim was sent to, without public mail services and the excluded ones. */
export function sentDomains(recipients: string[], exclude: string[] = []): string[] {
  const skip = new Set(exclude.map((d) => d.toLowerCase()));
  const out = new Set<string>();
  for (const r of recipients) {
    const d = domainOf(r);
    if (d && !PUBLIC_MAIL.has(d) && !skip.has(d)) out.add(d);
  }
  return [...out];
}

// A subdomain of a claim's domain counts (claims.fnx.co.il under fnx.co.il).
function sameInsurer(sender: string, domain: string): boolean {
  const d = domain.trim().toLowerCase();
  return d !== "" && (sender === d || sender.endsWith(`.${d}`));
}

/** The one open claim whose insurer sent this and whose plate it names, or null. */
export function claimByPlateAndInsurer(
  from: string,
  texts: (string | null | undefined)[],
  claims: PlateClaim[],
): string | null {
  const sender = domainOf(from);
  if (!sender || PUBLIC_MAIL.has(sender)) return null;
  const plates = new Set(platesIn(texts));
  if (!plates.size) return null;
  const hits = new Set(
    claims
      .filter((c) => c.domains.some((d) => sameInsurer(sender, d)))
      .filter((c) => c.plates.some((p) => p !== null && plates.has(digits(p))))
      .map((c) => c.claimId),
  );
  return hits.size === 1 ? [...hits][0] : null;
}
