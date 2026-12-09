"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { EMAIL_COPY as C } from "@/lib/email/copy";
import { HANDLED_NONE, emailTargets } from "@/lib/email/pending";
import { HANDLING_LABEL } from "@/lib/handling/copy";
import type { HandlingStatus } from "@/lib/handling/types";
import type { EmailProposal, EvidenceOnClaim } from "@/lib/email/proposal";
import { dialogPrefill, stripView } from "@/lib/email/proposal-view";
import { formatILS } from "@/lib/handling/amounts";
import { REDIRECT_FROM } from "@/lib/handling/apply";
import HandlingDialog, { type DialogEmail } from "./HandlingDialog";

type Props = {
  claimId: string;
  email: DialogEmail;
  effective: HandlingStatus;
  demandAmount?: number | null;
  paidSoFar?: number | null;
  // The AI proposal for this email, when one is showable (spec 2026-12-02).
  proposal?: EmailProposal;
  evidenceOnClaim?: EvidenceOnClaim;
  currentInsurer?: string | null;
};

// The action row under an inbound email that still waits for the clerk: set the
// claim's status from it (the dialog files the email's attachment as evidence),
// or say it changes nothing.
const EVIDENCE_NAME = { payment_notice: "הודעת תשלום", rejection_letter: "מכתב דחייה" } as const;

export default function EmailActions({
  claimId, email, effective, demandAmount, paidSoFar, proposal, evidenceOnClaim, currentInsurer,
}: Props) {
  const router = useRouter();
  const [target, setTarget] = useState<HandlingStatus | "redirect" | null>(null);
  // Set when the dialog was opened from the AI proposal (pre-filled), not a plain button.
  const [fromProposal, setFromProposal] = useState(false);
  const view = proposal
    ? stripView(proposal, evidenceOnClaim ?? { payment_notice: false, rejection_letter: false }, email.attachments.length > 0)
    : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targets = emailTargets(effective);

  async function dismiss() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/emails/${email.id}/handled`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ outcome: HANDLED_NONE }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(C.actionFailed);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {view && (
        <div className="w-full rounded-xl border border-brand/30 bg-brand-soft p-3" dir="rtl">
          {view.kind === "propose" ? (
            <>
              <p className="text-sm text-ink">
                <span className="font-semibold">{C.proposalLabel}</span> {HANDLING_LABEL[view.target]}
              </p>
              {view.summary && <p className="mt-1 text-sm text-ink/80" dir="auto">{view.summary}</p>}
              {view.items.length > 0 && (
                <ul className="mt-1 list-disc ps-5 text-sm text-ink/80">
                  {view.items.map((i, n) => (
                    <li key={n} dir="auto">{i}</li>
                  ))}
                </ul>
              )}
              {view.payment != null && <p className="mt-1 text-sm text-ink/80">{formatILS(view.payment)}</p>}
              {view.reason && <p className="mt-1 text-sm text-ink/80" dir="auto">{view.reason}</p>}
              {/* The email's own lines behind the proposal, so the clerk can check it against the mail. */}
              {view.sourceLines.length > 0 && (
                <div className="mt-2 border-s-2 border-brand/30 ps-2">
                  <p className="text-xs text-muted">{C.proposalSource}</p>
                  {view.sourceLines.map((l, n) => (
                    <p key={n} className="text-xs italic text-ink/70" dir="auto">
                      “{l}”
                    </p>
                  ))}
                </div>
              )}
              {view.needsEvidence && (
                <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800">
                  {C.proposalNeedsEvidence(EVIDENCE_NAME[view.needsEvidence])}
                </p>
              )}
              <div className="mt-2 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setFromProposal(true);
                    setTarget(view.target);
                  }}
                  className="rounded-full bg-brand px-3 py-1 text-xs font-semibold text-white hover:opacity-90"
                >
                  {C.proposalConfirm}
                </button>
                <span className="text-xs text-muted">{C.proposalHint}</span>
              </div>
            </>
          ) : (
            <p className="text-sm text-ink/80">
              {view.kind === "none" ? C.proposalNone : view.kind === "attachment" ? C.proposalAttachment : C.proposalUnclear}
            </p>
          )}
        </div>
      )}
      {targets.length > 0 && <span className="text-xs font-medium text-muted">{C.actionsLabel}</span>}
      {targets.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => {
            setFromProposal(false);
            setTarget(s);
          }}
          className="rounded-full bg-white px-3 py-1 text-xs font-medium text-ink ring-1 ring-inset ring-line hover:ring-brand hover:text-brand"
        >
          {HANDLING_LABEL[s]}
        </button>
      ))}
      {REDIRECT_FROM.has(effective) && (
        <button
          type="button"
          onClick={() => {
            setFromProposal(false);
            setTarget("redirect");
          }}
          className="rounded-full bg-white px-3 py-1 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-300 hover:bg-amber-50"
        >
          {C.actionRedirect}
        </button>
      )}
      <button
        type="button"
        onClick={dismiss}
        disabled={busy}
        className={
          view?.kind === "none"
            ? "ms-auto rounded-full bg-brand px-3 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
            : "ms-auto text-xs text-muted underline-offset-2 hover:text-ink hover:underline disabled:opacity-50"
        }
      >
        {C.actionNone}
      </button>
      {error && <span className="w-full text-xs text-red-600">{error}</span>}

      {target && (
        <HandlingDialog
          claimId={claimId}
          effective={effective}
          demandAmount={demandAmount}
          paidSoFar={paidSoFar}
          currentInsurer={currentInsurer}
          initialTarget={target}
          email={email}
          proposal={
            fromProposal && proposal && view?.kind === "propose"
              ? { target: view.target, prefill: dialogPrefill(proposal, paidSoFar ?? null) }
              : undefined
          }
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  );
}
