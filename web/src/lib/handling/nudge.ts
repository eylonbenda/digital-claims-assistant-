// A reminder to an insurer that has gone quiet. Pure.
//
// Pilot feedback (Nadav, TA garage, 2026-12-20): on third-party claims most of the
// clerk's day is chasing insurers that do not answer email — a reminder after a
// week, two weeks, a month. This decides when a claim is due for one and writes it;
// the clerk still reads, edits and sends it herself from the claim.
import { isAutoEmail } from "@/lib/email/pending";
import type { EmailRow } from "@/lib/email/load";
import { AWAITING_INSURER } from "./followup";
import type { HandlingStatus } from "./types";

/** Days without any word from or to the insurer before a reminder is offered. */
export const NUDGE_AFTER_DAYS = 7;
/** From here on the reminder also asks for the decision the insurer owes. */
export const DECISION_DUE_DAYS = 30;
/** claim_events.type written when a reminder goes out (send-from-claim route). */
export const EV_INSURER_NUDGED = "insurer_nudged";

const DAY_MS = 86_400_000;

// Built once: constructing a formatter costs far more than using it.
const IL_DAY = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Jerusalem",
});

// dd/mm/yyyy of a timestamp, on the Israeli calendar (a late-evening send is that day, not UTC's).
export function ilDay(at: string): string {
  const parts = IL_DAY.formatToParts(new Date(at));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")}`;
}

export type NudgeEmail = Pick<
  EmailRow,
  "direction" | "kind" | "delivery_failed" | "received_at" | "handled_as" | "match_method"
>;

export type NudgeState = {
  /** Whole days since the last word either way (or since the claim was sent). */
  daysSilent: number;
  /** Whole days since the claim went to this insurer; null when unknown. */
  daysSinceSent: number | null;
  sentAt: string | null;
  /** Reminders already sent since the insurer last wrote. */
  nudgesSoFar: number;
};

const days = (from: string, now: Date) => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / DAY_MS));
const latest = (xs: (string | null | undefined)[]) =>
  xs.reduce<string | null>((m, x) => (x && (!m || Date.parse(x) > Date.parse(m)) ? x : m), null);

/** A real word from the insurer's side: inbound, not the business's own mail, not an auto-reply. */
function fromInsurer(e: NudgeEmail): boolean {
  return e.direction === "inbound" && e.kind !== "business" && !isAutoEmail(e);
}

export type NudgeInput = {
  status: HandlingStatus | null;
  closed: boolean;
  emails: NudgeEmail[];
  sentAt: string | null;
  nudgedAts: string[];
  /** Times the clerk dealt with the insurer outside the system (a phone call). */
  touchedAts?: string[];
  statusChangedAt?: string | null;
  now: Date;
};

// The send date, the insurer's last word, and the latest contact of any kind.
function signals(input: NudgeInput) {
  const outbound = input.emails.filter((e) => e.direction === "outbound" && !e.delivery_failed);
  const sentAt =
    input.sentAt ??
    outbound.reduce<string | null>(
      (m, e) => (!m || Date.parse(e.received_at) < Date.parse(m) ? e.received_at : m),
      null,
    );
  const lastInsurer = latest(input.emails.filter(fromInsurer).map((e) => e.received_at));
  const lastContact = latest([
    sentAt,
    lastInsurer,
    ...outbound.map((e) => e.received_at),
    ...(input.touchedAts ?? []),
    input.statusChangedAt,
  ]);
  return { sentAt, lastInsurer, lastContact };
}

/** The last word either way, whatever the claim's status; null when there is none. */
export function insurerLastContact(input: NudgeInput): string | null {
  return signals(input).lastContact;
}

/**
 * Whether a reminder is due, and how firm it should be. Null when the next move is
 * not the insurer's (not sent, docs requested, rejected, closed …) or the insurer
 * has been heard from, or dealt with, within NUDGE_AFTER_DAYS.
 * `sentAt` = when the claim last went to this insurer (submission_confirmed).
 */
export function nudgeState(input: NudgeInput): NudgeState | null {
  const { status, now } = input;
  if (!status || input.closed || !AWAITING_INSURER.has(status)) return null;

  const { sentAt, lastInsurer, lastContact } = signals(input);
  if (!lastContact) return null;

  const daysSilent = days(lastContact, now);
  if (daysSilent < NUDGE_AFTER_DAYS) return null;

  const since = latest([lastInsurer, sentAt]);
  const nudgesSoFar = input.nudgedAts.filter((at) => !since || Date.parse(at) > Date.parse(since)).length;
  return { daysSilent, daysSinceSent: sentAt ? days(sentAt, now) : null, sentAt, nudgesSoFar };
}

/**
 * The reminder text, in the business's voice. Goes out under the claim's own
 * subject (which names the event, both cars and the claim's short id), so the
 * body only refers to it. The clerk can edit it before sending.
 */
export function nudgeBody(input: {
  status: HandlingStatus;
  state: NudgeState;
  insurerClaimNumber: string | null;
  businessName: string | null;
}): string {
  const { state } = input;
  const ref = input.insurerClaimNumber?.trim() ? ` (מס' התביעה אצלכם: ${input.insurerClaimNumber.trim()})` : "";
  const sent = state.sentAt ? ` ביום ${ilDay(state.sentAt)}` : "";
  const again = state.nudgesSoFar > 0;

  const lines: string[] = ["שלום רב,", ""];
  if (input.status === "approved_awaiting_payment") {
    lines.push(
      `בהמשך לאישור התביעה שבנדון${ref}, טרם התקבל התשלום.`,
      again
        ? "זו פנייה חוזרת בנושא. נבקש לעדכן אותנו בהקדם מתי יועבר התשלום."
        : "נבקש לעדכן אותנו מתי יועבר התשלום.",
    );
  } else if (input.status === "appeal") {
    lines.push(
      `בהמשך לערעור ששלחנו על החלטתכם בתביעה שבנדון${ref}, טרם קיבלנו את תשובתכם.`,
      again ? "זו פנייה חוזרת בנושא. נבקש את תשובתכם בהקדם." : "נבקש לקבל את תשובתכם.",
    );
  } else {
    lines.push(
      `בהמשך לתביעה שבנדון, שהגשנו אליכם${sent}${ref}, טרם קיבלנו מכם תשובה.`,
      again
        ? "זו פנייה חוזרת, ולא קיבלנו מענה לפניותינו הקודמות. נבקש לעדכן אותנו בהקדם מה מצב הטיפול בתביעה, והאם חסר מסמך כלשהו."
        : "נבקש לעדכן אותנו מה מצב הטיפול בתביעה, והאם חסר מסמך כלשהו.",
    );
    if (state.daysSinceSent !== null && state.daysSinceSent >= DECISION_DUE_DAYS) {
      lines.push(
        "",
        `חלפו ${state.daysSinceSent} ימים מאז הגשת התביעה. לפי ההוראות לעניין יישוב תביעות, על המבטחת למסור הודעה על הכרעתה תוך 30 יום ממועד קבלת המסמכים הנדרשים. נבקש לקבל את הכרעתכם בתביעה.`,
      );
    }
  }
  lines.push("", "בברכה,");
  if (input.businessName?.trim()) lines.push(input.businessName.trim());
  return lines.join("\n");
}

/** Short line over the reminder button. */
export function nudgeHeadline(state: NudgeState): string {
  const d = state.daysSilent === 1 ? "יום אחד" : `${state.daysSilent} ימים`;
  return state.nudgesSoFar > 0
    ? `אין תשובה מהמבטחת כבר ${d}, גם אחרי ${state.nudgesSoFar === 1 ? "תזכורת אחת" : `${state.nudgesSoFar} תזכורות`}`
    : `אין תשובה מהמבטחת כבר ${d}`;
}
