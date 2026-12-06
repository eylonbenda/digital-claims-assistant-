// What the model proposes for an inbound insurer email, and whether a stored
// proposal is still worth showing. Pure.
// Spec: docs/superpowers/specs/2026-12-02-insurer-email-analysis-design.md
import { parseAmount } from "@/lib/handling/amounts";
import type { HandlingStatus } from "@/lib/handling/types";
import { emailTargets, isPendingEmail, type PendingClaim } from "./pending";

/** payload: ProposalPayload */
export const EV_EMAIL_ANALYZED = "insurer_email_analyzed";

// Statuses an insurer email can report. appeal/legal are the business's own moves: never proposed.
export const PROPOSABLE: readonly HandlingStatus[] = [
  "docs_requested",
  "approved_awaiting_payment",
  "partial_paid",
  "paid",
  "rejected",
];

export type ProposalTarget = HandlingStatus | "none" | "unclear";

export type EmailProposal = {
  target: ProposalTarget;
  summary: string;
  requestedItems: string[];
  /** The payment THIS email reports — not the claim's cumulative total. */
  paymentAmount: number | null;
  rejectionReason: string | null;
  contentInAttachment: boolean;
  /** The body lines the filled fields came from. */
  sourceLines: string[];
};

/** Which evidence documents the claim already holds (paid/rejected need one). */
export type EvidenceOnClaim = Record<"payment_notice" | "rejection_letter", boolean>;

export type ProposalPayload = {
  email_id: string;
  from_status: HandlingStatus;
  model: string;
  proposal: EmailProposal;
};

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const str = (v: unknown, max: number) => (typeof v === "string" ? clip(v.trim(), max) : "");
const strList = (v: unknown, n: number, max: number) =>
  Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : [];

// Whole numbers in the text, thousands separators (comma or space) allowed.
const NUMBER = /\d{1,3}(?:[ ,]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?/g;

/** Does the body state this amount literally (ignoring separators and the ₪ sign)? */
export function amountInBody(amount: number, body: string): boolean {
  for (const m of body.matchAll(NUMBER)) {
    const n = Number(m[0].replace(/[ ,]/g, ""));
    if (Number.isFinite(n) && Math.abs(n - amount) < 0.005) return true;
  }
  return false;
}

const EMPTY: Omit<EmailProposal, "target" | "summary" | "contentInAttachment" | "sourceLines"> = {
  requestedItems: [],
  paymentAmount: null,
  rejectionReason: null,
};

/** The model's JSON → a proposal the UI may show, or null when unreadable. */
export function parseProposal(
  raw: string,
  ctx: { body: string; allowed: HandlingStatus[] },
): EmailProposal | null {
  let o: Record<string, unknown>;
  try {
    const v = JSON.parse(raw) as unknown;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    o = v as Record<string, unknown>;
  } catch {
    return null;
  }

  const base = {
    summary: str(o.summary_he, 200),
    contentInAttachment: o.content_in_attachment === true,
    sourceLines: strList(o.source_lines, 5, 200),
  };
  const t = o.target;
  if (t === "none" || t === "unclear") return { target: t, ...base, ...EMPTY };
  const legal =
    typeof t === "string" &&
    (PROPOSABLE as readonly string[]).includes(t) &&
    (ctx.allowed as readonly string[]).includes(t);
  if (!legal) return { target: "unclear", ...base, ...EMPTY };
  const target = t as HandlingStatus;

  let paymentAmount: number | null = null;
  if (target === "paid" || target === "partial_paid") {
    const parsed = parseAmount(o.payment_amount);
    if (parsed.ok && parsed.value && amountInBody(parsed.value, ctx.body)) paymentAmount = parsed.value;
  }
  return {
    target,
    ...base,
    requestedItems: target === "docs_requested" ? strList(o.requested_items, 10, 120) : [],
    paymentAmount,
    rejectionReason: target === "rejected" ? str(o.rejection_reason, 300) || null : null,
  };
}

export type ProposalEvent = { type: string; created_at: string; payload_json: unknown };
export type ProposalEmail = Parameters<typeof isPendingEmail>[0] & { id: string };

function payloadOf(ev: ProposalEvent): ProposalPayload | null {
  if (ev.type !== EV_EMAIL_ANALYZED) return null;
  const p = ev.payload_json as Partial<ProposalPayload> | null;
  if (!p || typeof p !== "object" || typeof p.email_id !== "string" || typeof p.from_status !== "string") return null;
  const pr = p.proposal as Partial<EmailProposal> | undefined;
  if (!pr || typeof pr !== "object" || typeof pr.target !== "string") return null;
  return p as ProposalPayload;
}

const eventsFor = (events: ProposalEvent[], emailId: string) =>
  events
    .map((ev) => ({ ev, p: payloadOf(ev) }))
    .filter((x): x is { ev: ProposalEvent; p: ProposalPayload } => x.p !== null && x.p.email_id === emailId)
    .sort((a, b) => b.ev.created_at.localeCompare(a.ev.created_at));

/** The proposal to show under this email now, or null. */
export function showableProposal(
  events: ProposalEvent[],
  email: ProposalEmail,
  claim: PendingClaim,
): EmailProposal | null {
  if (!isPendingEmail(email, claim) || !claim.handlingEffective) return null;
  const newest = eventsFor(events, email.id).find((x) => x.p.from_status === claim.handlingEffective);
  if (!newest) return null;
  const { proposal } = newest.p;
  if (proposal.target === "none" || proposal.target === "unclear") return proposal;
  return emailTargets(claim.handlingEffective).includes(proposal.target) ? proposal : null;
}

/** Pending emails analyzed only from a status the claim has since left: re-analyze these. */
export function staleEmailIds(events: ProposalEvent[], emails: ProposalEmail[], claim: PendingClaim): string[] {
  if (!claim.handlingEffective) return [];
  return emails
    .filter((e) => isPendingEmail(e, claim))
    .filter((e) => {
      const mine = eventsFor(events, e.id);
      return mine.length > 0 && !mine.some((x) => x.p.from_status === claim.handlingEffective);
    })
    .map((e) => e.id);
}

/**
 * What the claim page shows and re-runs. `enabled` is the INSURER_EMAIL_AI flag:
 * off is a kill switch — stored proposals stop showing too, not just new analyses.
 */
export function proposalsForClaim(
  events: ProposalEvent[],
  emails: ProposalEmail[],
  claim: PendingClaim,
  enabled: boolean,
): { proposals: Record<string, EmailProposal>; stale: string[] } {
  if (!enabled) return { proposals: {}, stale: [] };
  const proposals: Record<string, EmailProposal> = {};
  for (const e of emails) {
    const p = showableProposal(events, e, claim);
    if (p) proposals[e.id] = p;
  }
  return { proposals, stale: staleEmailIds(events, emails, claim) };
}
