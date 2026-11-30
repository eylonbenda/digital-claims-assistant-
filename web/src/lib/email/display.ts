// How a stored email reads to the clerk: whose it is, and what they actually wrote.
// Pure — spec: docs/superpowers/specs/2026-11-28-email-timeline-design.md §5–6.
import { INSURER_DIRECTORY } from "@/lib/submission/directory";
import { addressOf } from "./classify";

// Lines that open quoted reply history. Anchored to the start of a line, so a
// "From:" inside a sentence is never a cut point. A false cut hides the insurer's
// actual request, so every marker is narrow: under-folding just shows more text.
const ALWAYS_QUOTE: RegExp[] = [
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^_{10,}$/,
  /^On .+ wrote:$/,
  // Hebrew Gmail: "בתאריך …, <שם> <addr>:" or "… כתב/ה:".
  /^בתאריך .+(כתב\/ה|<[^<>\s]+@[^<>\s]+>):$/,
];
// "מאת:" also opens a formal Hebrew letter (לכבוד / מאת / הנדון): it starts a quote
// only as part of a mail header block, with another header field right below it.
const HEADER_FROM = /^(From|מאת):\s/;
const HEADER_FIELD = /^(Sent|Date|To|Cc|Subject|נשלח|תאריך|אל|עותק|נושא):/;
// Bidi control marks Hebrew mail clients put around attribution lines.
const BIDI = /[‎‏‪-‮⁦-⁩]/g;

function quoteStartsAt(lines: string[], i: number): boolean {
  const l = lines[i];
  if (ALWAYS_QUOTE.some((re) => re.test(l))) return true;
  if (HEADER_FROM.test(l)) return lines.slice(i + 1, i + 5).some((n) => HEADER_FIELD.test(n));
  // A run of quoted lines, not a lone "> 5,000" inside their own text.
  return l.startsWith(">") && (lines[i + 1] ?? "").startsWith(">");
}

/** The sender's own text, and the quoted history below it (null when there is none). */
export function splitQuoted(body: string | null): { own: string; quoted: string | null } {
  if (!body) return { own: "", quoted: null };
  const lines = body.split(/\r?\n/);
  const clean = lines.map((l) => l.replace(BIDI, "").trim());
  const at = clean.findIndex((_, i) => quoteStartsAt(clean, i));
  if (at <= 0) return { own: dropInlineImages(body), quoted: null };
  const own = dropInlineImages(lines.slice(0, at).join("\n")).trim();
  // Nothing of their own above the quote (a bare forward): show it all, never an empty bubble.
  if (!own) return { own: dropInlineImages(body), quoted: null };
  return { own, quoted: lines.slice(at).join("\n").trim() };
}

// "[cid:…]" — where Outlook had an inline image (a logo); plain text has nothing to show.
const INLINE_IMAGE_LINE = /^[ \t]*\[cid:[^\]\n]*\][ \t]*(\r?\n|$)/gm;
const dropInlineImages = (text: string) => text.replace(INLINE_IMAGE_LINE, "");

/**
 * File names the body embeds inline ("[cid:image001.png@01DA…]"): a signature logo,
 * usually. Lower-cased. Only names the cid spells out — an opaque cid matches nothing.
 */
export function inlineImageNames(body: string | null): Set<string> {
  const names = new Set<string>();
  for (const m of (body ?? "").matchAll(/\[cid:([^\]@\s]+)(?:@[^\]]*)?\]/gi)) names.add(m[1].toLowerCase());
  return names;
}

// A legal/confidentiality notice or a mail-gateway stamp at the foot of the message.
// Narrow on purpose (a false fold hides the insurer's request): a confidentiality
// paragraph must be long, never the first paragraph, and everything after it folds too.
const CONFIDENTIAL = /סודי|חסוי|confidential|privileged|intended (solely )?for the (named )?(addressee|recipient)/i;
const DISCLAIMER_MIN = 80;
const GATEWAY = /^(For more information on MetaDefender|This (e-?mail|message) (has been|was) scanned)/i;

/** The message, and the disclaimer/gateway footer below it (null when there is none). */
export function splitFooter(text: string): { own: string; footer: string | null } {
  const lines = text.split(/\r?\n/);
  const clean = lines.map((l) => l.replace(BIDI, "").trim());
  let seenText = false;
  for (let i = 0; i < lines.length; i++) {
    if (!clean[i]) continue;
    const opensParagraph = i === 0 || !clean[i - 1];
    if (opensParagraph && seenText) {
      let end = i;
      while (end < lines.length && clean[end]) end++;
      const para = clean.slice(i, end).join(" ");
      if (GATEWAY.test(para) || (para.length >= DISCLAIMER_MIN && CONFIDENTIAL.test(para))) {
        return { own: lines.slice(0, i).join("\n").trim(), footer: lines.slice(i).join("\n").trim() };
      }
    }
    seenText = true;
  }
  return { own: text, footer: null };
}

/** The insurer whose mail domain the address is on (subdomains count), or null. */
export function insurerLabelForDomain(addr: string): string | null {
  const address = addressOf(addr);
  if (!address) return null;
  const domain = address.slice(address.lastIndexOf("@") + 1);
  for (const entry of Object.values(INSURER_DIRECTORY)) {
    if (entry.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return entry.label;
  }
  return null;
}

/** Insurer name by domain, else the claim's insurer when we wrote to this address, else the address. */
export function senderLabel(
  addr: string,
  ctx: { claimInsurerLabel: string | null; outboundRecipients: string[] },
): string {
  const byDomain = insurerLabelForDomain(addr);
  if (byDomain) return byDomain;
  const address = addressOf(addr);
  if (ctx.claimInsurerLabel && address && ctx.outboundRecipients.some((r) => addressOf(r) === address)) {
    return ctx.claimInsurerLabel;
  }
  return addr;
}

const REPLY_PREFIX = /^\s*((re|fw|fwd|aw|השב|העבר|תשובה)\s*:\s*)+/i;
// The correlation id our submission subject carries (first 8 hex of the claim id),
// wherever it sits — an insurer may append its own reference after it ("— d0b49dc3
// CRM:…"). It must contain a letter: an all-digit "— 12345678" is a licence plate.
const SHORT_ID = /\s*—\s*(?=[0-9]*[a-f])[0-9a-f]{8}(?![0-9a-z])/gi;

/** The subject without its leading RE:/FW: chain. */
export function stripReplyPrefix(subject: string): string {
  return subject.replace(REPLY_PREFIX, "");
}

/** A subject for reading: no RE:/FW: chain, no claim id (it scrambles RTL text). */
export function displaySubject(subject: string): string {
  return stripReplyPrefix(subject).replace(SHORT_ID, "").trim();
}
