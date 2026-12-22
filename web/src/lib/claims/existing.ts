// A claim the clerk already sent to the insurer before the business used Opentik —
// the open rows of her Excel. Pure planner behind POST /api/claims/existing.
//
// Pilot (TA garage, 2026-12-20): the clerk tracks open third-party claims in Excel.
// Unless those come in too, she keeps the Excel for months and the reminders to a
// silent insurer (lib/handling/nudge.ts) only start once a new claim reaches one.
// No client link goes out: the client already gave everything, and was not asked here.
import { validRecipient } from "@/lib/submission/confirm";
import { INSURER_DIRECTORY } from "@/lib/submission/directory";
import { sentMilestoneFor } from "@/lib/handling/transitions";
import { FOLLOW_UP_AFTER, followUpDays, followUpKeyFor } from "@/lib/handling/followup";
import type { HandlingStatus } from "@/lib/handling/types";
import type { ClaimData } from "@/lib/formfill/types";
import { parseAmount } from "@/lib/handling/amounts";

export const EXISTING_TYPES = ["third_party_report", "own_policy"] as const;
export type ExistingType = (typeof EXISTING_TYPES)[number];

// Where the claim can stand when it comes in. Later states (paid, rejected, legal)
// are not worth tracking from scratch; a claim like that is closed in the Excel.
export const EXISTING_STATUSES = ["sent", "docs_requested", "approved_awaiting_payment"] as const;
export type ExistingStatus = (typeof EXISTING_STATUSES)[number];

/** claim_events.type of the import itself (the submission_confirmed row is the send). */
export const EV_CLAIM_IMPORTED = "claim_imported";
/** Shown on the timeline next to the "sent" status. */
export const IMPORTED_NOTE = "נשלח למבטחת לפני שהתיק נוסף לאופנטיק";

export type ExistingClaimInput = {
  client_name?: unknown;
  client_phone?: unknown;
  claim_type?: unknown;
  insurer?: unknown; // INSURER_DIRECTORY key
  recipient?: unknown; // the address the claim went to
  sent_on?: unknown; // yyyy-mm-dd
  status?: unknown;
  our_plate?: unknown;
  tp_plate?: unknown;
  event_date?: unknown; // yyyy-mm-dd
  insurer_claim_number?: unknown;
  demand_amount?: unknown;
};

export type ExistingClaimPlan = {
  claim: Record<string, unknown>;
  thirdParty: { plate: string | null; insurer: string } | null;
  events: { type: string; created_at: string; payload_json: Record<string, unknown> }[];
  followUp: { key: string; title: string; due_at: string; track: ExistingType } | null;
};

const DAY_MS = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Older than this is not an open claim worth chasing: it belongs to a lawyer.
const MAX_AGE_DAYS = 3 * 365;

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const digits = (v: unknown): string | null => {
  const d = typeof v === "string" ? v.replace(/\D/g, "") : "";
  return d.length >= 5 && d.length <= 8 ? d : null;
};
// A calendar date, at midday Israel time so it reads as that day in every zone we show.
const dayAt = (d: string) => `${d}T09:00:00.000Z`;
const validDay = (d: string) => {
  if (!DATE_RE.test(d)) return false;
  const t = new Date(dayAt(d));
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; // rejects 2026-02-30
};

export function planExistingClaim(
  input: ExistingClaimInput,
  agentId: string,
  now: Date,
): { error: string } | ExistingClaimPlan {
  const clientName = text(input.client_name, 120);
  if (!clientName) return { error: "חסר שם הלקוח" };

  const claimType = input.claim_type as ExistingType;
  if (!EXISTING_TYPES.includes(claimType)) return { error: "יש לבחור סוג תביעה" };

  const insurer = typeof input.insurer === "string" ? input.insurer : "";
  if (!Object.hasOwn(INSURER_DIRECTORY, insurer)) return { error: "יש לבחור את המבטחת" };

  const recipient = typeof input.recipient === "string" ? validRecipient(input.recipient)?.toLowerCase() : null;
  if (!recipient) return { error: "כתובת המייל של המבטחת אינה תקינה" };

  const sentOn = typeof input.sent_on === "string" ? input.sent_on : "";
  if (!validDay(sentOn)) return { error: "יש למלא מתי נשלחה התביעה" };
  const sentAt = dayAt(sentOn);
  const sentMs = Date.parse(sentAt);
  if (sentMs > now.getTime() + DAY_MS) return { error: "תאריך השליחה עוד לא הגיע" };
  if (now.getTime() - sentMs > MAX_AGE_DAYS * DAY_MS) return { error: "התביעה נשלחה לפני יותר משלוש שנים" };

  const status = input.status as ExistingStatus;
  if (!EXISTING_STATUSES.includes(status)) return { error: "יש לבחור איפה התביעה עומדת" };

  let eventDate: string | null = null;
  if (input.event_date !== undefined && input.event_date !== null && input.event_date !== "") {
    if (typeof input.event_date !== "string" || !validDay(input.event_date)) return { error: "תאריך האירוע אינו תקין" };
    if (Date.parse(dayAt(input.event_date)) > sentMs) return { error: "תאריך האירוע מאוחר מתאריך השליחה" };
    eventDate = input.event_date;
  }

  const amount = parseAmount(input.demand_amount === "" ? null : input.demand_amount);
  if (!amount.ok) return { error: "סכום הדרישה אינו תקין" };
  const demandAmount = amount.value;

  const ourPlate = digits(input.our_plate);
  const tpPlate = claimType === "third_party_report" ? digits(input.tp_plate) : null;
  const insurerClaimNumber = text(input.insurer_claim_number, 40);
  const isTp = claimType === "third_party_report";
  const milestone = sentMilestoneFor(claimType)!;

  // The canonical claim data the rest of the app reads (subject line, forms, cards).
  // Only what the clerk typed; every field of ClaimData is optional.
  const formData: ClaimData = {
    claim_type: claimType,
    ...(isTp ? { fault: "third_party" as const } : {}),
    ...(ourPlate ? { vehicle: { plate: ourPlate } } : {}),
    ...(eventDate ? { accident: { date: eventDate } } : {}),
    ...(isTp ? { third_parties: [{ ...(tpPlate ? { vehicle_plate: tpPlate } : {}), insurer }] } : {}),
    ...(insurerClaimNumber && isTp ? { tp_claim_number: insurerClaimNumber } : {}),
  };

  const claim: Record<string, unknown> = {
    agent_id: agentId,
    client_name: clientName,
    client_phone: text(input.client_phone, 30),
    claim_type: claimType,
    status: "checklist_active",
    ...(isTp ? { at_fault_insurer: insurer, fault: "third_party" } : { policy_insurer: insurer }),
    summary_json: { form_data: formData, imported: { at: now.toISOString(), sent_on: sentOn } },
    checklist_state: { [milestone]: true },
    handling_status: status,
    handling_status_changed_at: status === "sent" ? sentAt : now.toISOString(),
    ...(ourPlate ? { plate: ourPlate } : {}),
    ...(insurerClaimNumber ? { insurer_claim_number: insurerClaimNumber } : {}),
    ...(demandAmount !== null ? { demand_amount: demandAmount } : {}),
  };

  const events: ExistingClaimPlan["events"] = [
    {
      type: "submission_confirmed",
      created_at: sentAt,
      // The recipient joins the claim's compose allow-list, so reminders can go to it.
      payload_json: { recipient, insurerKey: insurer, imported: true, note: IMPORTED_NOTE },
    },
  ];
  if (status !== "sent") {
    events.push({ type: "handling_changed", created_at: now.toISOString(), payload_json: { from: "sent", to: status } });
  }
  events.push({ type: EV_CLAIM_IMPORTED, created_at: now.toISOString(), payload_json: { status, sent_on: sentOn } });

  // The follow-up the status calls for, counted from the send for a claim still
  // waiting on the insurer — a claim sent three weeks ago is due a reminder today.
  const key = followUpKeyFor(claimType);
  const next = FOLLOW_UP_AFTER[status as HandlingStatus];
  const days = followUpDays(status as HandlingStatus, claimType);
  const from = status === "sent" ? sentMs : now.getTime();
  const followUp =
    key && next && days !== null
      ? { key, title: next.title, due_at: new Date(from + days * DAY_MS).toISOString(), track: claimType }
      : null;

  return { claim, thirdParty: isTp ? { plate: tpPlate, insurer } : null, events, followUp };
}

/** Whether a claim came in through the existing-claim form. */
export function isImportedClaim(summary: unknown): boolean {
  return !!(summary && typeof summary === "object" && (summary as { imported?: unknown }).imported);
}
