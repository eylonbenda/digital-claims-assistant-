// How an AI email proposal shows on the email card, and what it pre-fills in the
// status dialog. Pure. Spec: docs/superpowers/specs/2026-12-02-insurer-email-analysis-design.md
import { requirementFor } from "@/lib/handling/transitions";
import { parseAmount } from "@/lib/handling/amounts";
import { prefillNote } from "./pending";
import type { HandlingStatus } from "@/lib/handling/types";
import type { EmailProposal, EvidenceOnClaim } from "./proposal";

export type DialogPrefill = { note: string; paidTotal: string; payment: number | null };

export function dialogPrefill(p: EmailProposal, paidSoFar: number | null): DialogPrefill {
  const note =
    p.target === "docs_requested"
      ? p.requestedItems.map((i) => `• ${i}`).join("\n")
      : p.target === "rejected"
        ? (p.rejectionReason ?? "")
        : "";
  const takesPayment = p.target === "paid" || p.target === "partial_paid";
  const payment = takesPayment ? p.paymentAmount : null;
  // The dialog's paid field is the claim's cumulative total.
  const paidTotal = payment !== null ? String(Math.round(((paidSoFar ?? 0) + payment) * 100) / 100) : "";
  return { note, paidTotal, payment };
}

export type StripView =
  | {
      kind: "propose";
      target: HandlingStatus;
      summary: string;
      items: string[];
      payment: number | null;
      reason: string | null;
      // The body lines the proposal relies on — shown so the clerk can check it.
      sourceLines: string[];
      needsEvidence: "payment_notice" | "rejection_letter" | null;
    }
  | { kind: "none" }
  | { kind: "attachment" }
  | { kind: "unclear" };

export function stripView(p: EmailProposal, evidenceOnClaim: EvidenceOnClaim, emailHasAttachments: boolean): StripView {
  if (p.contentInAttachment) return { kind: "attachment" };
  if (p.target === "none") return { kind: "none" };
  if (p.target === "unclear") return { kind: "unclear" };
  const evidence = requirementFor(p.target).evidenceDoc ?? null;
  // The dialog offers the email's own attachments as the evidence.
  const needsEvidence = evidence && !evidenceOnClaim[evidence] && !emailHasAttachments ? evidence : null;
  return {
    kind: "propose",
    target: p.target,
    summary: p.summary,
    items: p.requestedItems,
    payment: p.paymentAmount,
    reason: p.rejectionReason,
    sourceLines: p.sourceLines,
    needsEvidence,
  };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
// Amounts compare by value: "17,500" and "17500" are the same figure.
const amount = (s: string) => {
  const r = parseAmount(s);
  return r.ok ? String(r.value) : norm(s);
};

/** Did the clerk change the proposal before applying it? */
export function isEdited(
  p: DialogPrefill & { target: HandlingStatus },
  submitted: { target: HandlingStatus; note: string; paidTotal: string },
): boolean {
  return (
    submitted.target !== p.target ||
    norm(submitted.note) !== norm(p.note) ||
    amount(submitted.paidTotal) !== amount(p.paidTotal)
  );
}

/**
 * What HandlingDialog opens with. Also the baseline `isEdited` compares against,
 * so a field the dialog filled on its own (paid so far) never counts as an edit.
 */
export function dialogStart(
  proposal: { target: HandlingStatus; prefill: DialogPrefill } | undefined,
  // A status, or one of the dialog's own actions (e.g. "redirect"), which never takes a proposal.
  initialTarget: string | undefined,
  emailBody: string | null | undefined,
  paidSoFar: number | null | undefined,
): { fromProposal: boolean; note: string; paidAmount: string } {
  const fromProposal = !!proposal && proposal.target === initialTarget;
  const note = fromProposal
    ? proposal!.prefill.note
    : initialTarget === "docs_requested" && emailBody !== undefined
      ? prefillNote(emailBody)
      : "";
  const paidAmount =
    fromProposal && proposal!.prefill.paidTotal
      ? proposal!.prefill.paidTotal
      : initialTarget === "partial_paid" && paidSoFar
        ? String(paidSoFar)
        : "";
  return { fromProposal, note, paidAmount };
}
