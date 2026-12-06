// The claim's correspondence as one story: what we sent, what came back, what the
// status became, and how long each wait was. Pure — spec:
// docs/superpowers/specs/2026-11-28-email-timeline-design.md §2.
import { isHandlingStatus, type HandlingStatus } from "@/lib/handling/types";
import type { EmailRow } from "./load";
import { INSURER_DIRECTORY } from "@/lib/submission/directory";
import { isAutoEmail, isBusinessReply, isPendingEmail, type PendingClaim } from "./pending";

export type TimelineEvent = {
  type: "submission_confirmed" | "handling_changed" | "insurer_redirected";
  created_at: string;
  payload_json: {
    to?: string;
    note?: string;
    email_id?: string;
    // insurer_redirected only — INSURER_DIRECTORY keys.
    from_insurer?: string | null;
    to_insurer?: string;
  } | null;
};

export type TimelineItem =
  | { kind: "email"; at: string; email: EmailRow; pending: boolean; auto: boolean; ours: boolean }
  | { kind: "status"; at: string; to: HandlingStatus; note: string | null }
  // The claim moved to another insurer: the mail above it went to the wrong one.
  | { kind: "redirect"; at: string; from: string | null; to: string; note: string | null }
  | { kind: "gap"; days: number; waiting: boolean };

const insurerLabel = (key: string) => INSURER_DIRECTORY[key]?.label ?? key;

/** Waits shorter than this many days are not worth a separator. */
export const GAP_DAYS = 3;
/** Longer histories collapse to their last KEEP_LAST entries. */
export const COLLAPSE_OVER = 8;
export const KEEP_LAST = 6;

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / DAY_MS);

type Entry = Exclude<TimelineItem, { kind: "gap" }>;

/**
 * Every item, oldest first. `hiddenCount` is how many leading items a collapsed
 * view hides (gaps included, so the visible part never opens on a gap).
 */
export function buildTimeline(
  emails: EmailRow[],
  events: TimelineEvent[],
  opts: { now: Date; claim: PendingClaim; expandAll?: boolean },
): { items: TimelineItem[]; hiddenCount: number; pendingCount: number } {
  const emailIds = new Set(emails.map((m) => m.id));
  const entries: Entry[] = [
    ...emails.map((email): Entry => ({
      kind: "email", at: email.received_at, email,
      pending: isPendingEmail(email, opts.claim), auto: isAutoEmail(email), ours: isBusinessReply(email),
    })),
    ...events.flatMap((e): Entry[] => {
      if (e.type === "insurer_redirected") {
        const to = e.payload_json?.to_insurer;
        if (!to) return [];
        return [{
          kind: "redirect", at: e.created_at, to: insurerLabel(to),
          from: e.payload_json?.from_insurer ? insurerLabel(e.payload_json.from_insurer) : null,
          note: e.payload_json?.note ?? null,
        }];
      }
      const to = e.type === "submission_confirmed" ? "sent" : e.payload_json?.to;
      if (!to || !isHandlingStatus(to)) return [];
      // A status set from an email is already told on that email's bubble
      // ("עודכן לפי המייל"). A separate chip would land at the click time, far
      // below the email, carrying the email's text again.
      const fromEmail = e.payload_json?.email_id;
      if (fromEmail && emailIds.has(fromEmail)) return [];
      return [{ kind: "status", at: e.created_at, to, note: e.payload_json?.note ?? null }];
    }),
  ];
  // Stable: on a tie an email stays ahead of the status it caused.
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  // Collapse, but never past an email still waiting for the clerk.
  const firstPending = entries.findIndex((e) => e.kind === "email" && e.pending);
  const firstKept =
    !opts.expandAll && entries.length > COLLAPSE_OVER
      ? Math.min(entries.length - KEEP_LAST, firstPending === -1 ? Infinity : firstPending)
      : 0;
  const items: TimelineItem[] = [];
  let hiddenCount = 0;
  entries.forEach((entry, i) => {
    if (i > 0) {
      const days = daysBetween(entries[i - 1].at, entry.at);
      if (days >= GAP_DAYS) items.push({ kind: "gap", days, waiting: false });
    }
    if (i === firstKept) hiddenCount = items.length;
    items.push(entry);
  });

  // Still waiting on the insurer: the claim is out, open, and the last word isn't theirs.
  const last = entries[entries.length - 1];
  const theirs = last?.kind === "email" && last.email.direction === "inbound" && !last.auto && !last.ours;
  if (last && !theirs && opts.claim.handlingEffective && !opts.claim.closed) {
    // Counted from our last real step: an auto-reply is not the insurer moving.
    const since = [...entries].reverse().find((e) => !(e.kind === "email" && e.auto)) ?? last;
    const days = daysBetween(since.at, opts.now.toISOString());
    if (days >= GAP_DAYS) items.push({ kind: "gap", days, waiting: true });
  }

  return {
    items,
    hiddenCount,
    pendingCount: entries.filter((e) => e.kind === "email" && e.pending).length,
  };
}

/**
 * A key per item that survives a refresh: emails by id, status changes by time and
 * target (the n-th identical one gets a suffix), a gap by the item it precedes. Index
 * keys would let an open compose form attach to another bubble when the list shifts.
 */
export function timelineKeys(items: TimelineItem[]): string[] {
  const seen = new Map<string, number>();
  const base = items.map((it) => {
    if (it.kind === "email") return `email-${it.email.id}`;
    if (it.kind === "redirect") return `redirect-${it.at}-${it.to}`;
    if (it.kind === "status") {
      const k = `status-${it.at}-${it.to}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return n ? `${k}-${n}` : k;
    }
    return "";
  });
  return base.map((k, i) => {
    if (items[i].kind !== "gap") return k;
    const next = base.slice(i + 1).find(Boolean);
    return next ? `gap-before-${next}` : "gap-end";
  });
}
