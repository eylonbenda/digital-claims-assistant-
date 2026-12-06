"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  canTransition,
  requirementFor,
  type HandlingStatus,
} from "@/lib/handling/transitions";
import { HANDLING_STATUSES } from "@/lib/handling/types";
import { HANDLING_LABEL } from "@/lib/handling/copy";
import { formatILS } from "@/lib/handling/amounts";
import { EMAIL_COPY } from "@/lib/email/copy";
import { prefillNote } from "@/lib/email/pending";
import { dialogStart, isEdited, type DialogPrefill } from "@/lib/email/proposal-view";
import { REDIRECT_FROM } from "@/lib/handling/apply";
import { INSURER_DIRECTORY } from "@/lib/submission/directory";

const INSURERS = Object.entries(INSURER_DIRECTORY).map(([key, e]) => ({ key, label: e.label }));

// The inbound email a status update answers: its attachments are offered as the
// evidence, its body as the "what was asked" note, and it is marked handled.
export type DialogEmail = {
  id: string;
  body: string | null;
  attachments: { id: string; filename: string }[];
};
const UPLOAD = "upload";

const CLOSE_OPTIONS: { value: string; label: string }[] = [
  { value: "paid_closed", label: "שולמה ונסגרה" },
  { value: "rejected_final", label: "נדחתה — סופי" },
  { value: "for_information", label: "לידיעה בלבד" },
  { value: "other", label: "אחר" },
];

const EVIDENCE_LABEL: Record<string, string> = {
  payment_notice: "הודעת תשלום",
  rejection_letter: "מכתב דחייה",
};

type Props = {
  claimId: string;
  effective: HandlingStatus | null;
  // What is already recorded on the claim, to show beside the payment field.
  demandAmount?: number | null;
  paidSoFar?: number | null;
  // The claim's insurer (INSURER_DIRECTORY key) — left out of the redirect choices.
  currentInsurer?: string | null;
  // Opened from an email: the target is already chosen.
  initialTarget?: HandlingStatus | "redirect";
  email?: DialogEmail;
  // Opened from an AI proposal on the email: what it pre-fills (spec 2026-12-02).
  proposal?: { target: HandlingStatus; prefill: DialogPrefill };
  onClose: () => void;
  onRedirected?: () => void;
};

// Status dialog: pick a legal target, supply its required evidence/inputs,
// upload-then-transition. A failed PATCH after a successful upload leaves the
// doc in place — it is real evidence either way.
export default function HandlingDialog({
  claimId, effective, demandAmount, paidSoFar, currentInsurer, initialTarget, email, proposal, onClose, onRedirected,
}: Props) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<HandlingStatus | "close" | "revert" | "redirect" | null>(initialTarget ?? null);
  // Opened from an AI proposal: its fields are the starting point; otherwise the email body.
  // `start` is also the baseline the "edited" flag compares the submit against.
  const [start] = useState(() => dialogStart(proposal, initialTarget, email ? email.body : undefined, paidSoFar));
  const fromProposal = start.fromProposal;
  const [note, setNote] = useState(start.note);
  // Which file backs an evidence-gated status: an attachment of the email, or an upload.
  const [evidence, setEvidence] = useState<string>(email?.attachments[0]?.id ?? UPLOAD);
  const [closeReason, setCloseReason] = useState("for_information");
  const [lawyerName, setLawyerName] = useState("");
  const [lawyerPhone, setLawyerPhone] = useState("");
  const [lawyerEmail, setLawyerEmail] = useState("");
  const [paidAmount, setPaidAmount] = useState(start.paidAmount);
  const [redirectTo, setRedirectTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = HANDLING_STATUSES.filter((s) => canTransition(effective, s));
  // Only a real status target has requirements; the three actions below carry their own.
  const statusTarget = target && target !== "close" && target !== "revert" && target !== "redirect" ? target : null;
  const req = statusTarget ? requirementFor(statusTarget) : {};
  const canRedirect = !!effective && REDIRECT_FROM.has(effective);
  const takesPayment = target === "paid" || target === "partial_paid";

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (target === "redirect" && !redirectTo) {
        setError("יש לבחור את המבטחת הנכונה");
        setBusy(false);
        return;
      }
      if (statusTarget && req.evidenceDoc && evidence !== UPLOAD) {
        const up = await fetch(`/api/claims/${claimId}/documents/from-email`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attachment_id: evidence, type: req.evidenceDoc }),
        });
        if (!up.ok) {
          const j = await up.json().catch(() => ({}));
          setError((j as { error?: string }).error ?? "צירוף הקובץ מהמייל נכשל");
          setBusy(false);
          return;
        }
      } else if (statusTarget && req.evidenceDoc) {
        const file = fileRef.current?.files?.[0];
        if (!file) {
          setError(`יש לצרף ${EVIDENCE_LABEL[req.evidenceDoc]}`);
          setBusy(false);
          return;
        }
        const fd = new FormData();
        fd.append("type", req.evidenceDoc);
        fd.append("file", file);
        const up = await fetch(`/api/claims/${claimId}/documents`, { method: "POST", body: fd });
        if (!up.ok) {
          const j = await up.json().catch(() => ({}));
          setError((j as { error?: string }).error ?? "העלאת המסמך נכשלה");
          setBusy(false);
          return;
        }
      }

      // Amount before the transition: a mistyped number stops here. Optional.
      if (takesPayment && paidAmount.trim()) {
        const amountRes = await fetch(`/api/claims/${claimId}/amounts`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paid_amount: paidAmount }),
        });
        if (!amountRes.ok) {
          const j = await amountRes.json().catch(() => ({}));
          setError((j as { error?: string }).error ?? "שמירת הסכום נכשלה");
          setBusy(false);
          return;
        }
      }

      const body =
        target === "revert"
          ? { revert: true }
          : target === "redirect"
          ? {
              redirect: { insurer: redirectTo },
              ...(email ? { email_id: email.id } : {}),
              ...(note.trim() ? { note: note.trim() } : {}),
            }
          : target === "close"
          ? { close: { reason: closeReason, ...(note.trim() ? { note: note.trim() } : {}) } }
          : {
              to: target,
              ...(email ? { email_id: email.id } : {}),
              ...(note.trim() ? { note: note.trim() } : {}),
              ...(proposal && email
                ? {
                    proposal: {
                      email_id: email.id,
                      edited: isEdited(
                        { ...proposal.prefill, target: proposal.target, note: start.note, paidTotal: start.paidAmount },
                        { target: target as HandlingStatus, note, paidTotal: takesPayment ? paidAmount : "" },
                      ),
                    },
                  }
                : {}),
              ...(req.lawyer
                ? {
                    lawyer: {
                      name: lawyerName,
                      ...(lawyerPhone.trim() ? { phone: lawyerPhone } : {}),
                      ...(lawyerEmail.trim() ? { email: lawyerEmail } : {}),
                    },
                  }
                : {}),
            };

      const res = await fetch(`/api/claims/${claimId}/handling`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError((j as { error?: string }).error ?? "העדכון נכשל");
        setBusy(false);
        return;
      }
      router.refresh();
      onClose();
      // The send panel is where the claim goes next — addressed to the new insurer.
      if (target === "redirect") onRedirected?.();
    } catch {
      setError("העדכון נכשל — נסו שוב");
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" dir="rtl">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-zinc-900">עדכון סטטוס מול המבטחת</h3>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-600">
            ✕
          </button>
        </div>

        <p className="mb-3 text-sm text-zinc-500">
          סטטוס נוכחי:{" "}
          <span className="font-medium text-zinc-800">
            {effective ? HANDLING_LABEL[effective] : "טרם נשלחה"}
          </span>
        </p>

        <div className="mb-4 flex flex-wrap gap-2">
          {targets.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setTarget(s);
                setError(null);
                if (s === "docs_requested" && email && !note.trim()) setNote(prefillNote(email.body));
                // "Total paid so far" starts from what was already recorded — the clerk adds
                // to it rather than retyping. A full payment is never guessed from the demand:
                // insurers often pay a different sum, and a wrong prefill reads as fact.
                if (s === "partial_paid" && !paidAmount && paidSoFar) setPaidAmount(String(paidSoFar));
              }}
              className={`rounded-full px-3 py-1.5 text-sm ring-1 ring-inset ${
                target === s
                  ? "bg-blue-600 text-white ring-blue-600"
                  : "bg-white text-zinc-700 ring-zinc-300 hover:bg-zinc-50"
              }`}
            >
              {HANDLING_LABEL[s]}
            </button>
          ))}
          {effective === "sent" && (
            <button
              type="button"
              onClick={() => { setTarget("revert"); setError(null); }}
              className={`rounded-full px-3 py-1.5 text-sm ring-1 ring-inset ${
                target === "revert"
                  ? "bg-amber-600 text-white ring-amber-600"
                  : "bg-white text-amber-700 ring-amber-300 hover:bg-amber-50"
              }`}
            >
              ביטול שליחה (סומן בטעות)
            </button>
          )}
          {canRedirect && (
            <button
              type="button"
              onClick={() => { setTarget("redirect"); setError(null); }}
              className={`rounded-full px-3 py-1.5 text-sm ring-1 ring-inset ${
                target === "redirect"
                  ? "bg-amber-600 text-white ring-amber-600"
                  : "bg-white text-amber-700 ring-amber-300 hover:bg-amber-50"
              }`}
            >
              שליחה למבטחת אחרת
            </button>
          )}
          <button
            type="button"
            onClick={() => { setTarget("close"); setError(null); }}
            className={`rounded-full px-3 py-1.5 text-sm ring-1 ring-inset ${
              target === "close"
                ? "bg-zinc-800 text-white ring-zinc-800"
                : "bg-white text-zinc-700 ring-zinc-300 hover:bg-zinc-50"
            }`}
          >
            סגירת תביעה
          </button>
        </div>

        {target === "redirect" && (
          <div className="mb-3">
            <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              התיק יחזור ל&quot;טרם נשלחה&quot; עם המבטחת החדשה, ומסך השליחה ייפתח מחדש.
              המיילים הקודמים נשארים בתיק. אם הטופס מולא למבטחת הקודמת — מלאו טופס חדש לפני השליחה.
            </p>
            <label htmlFor="handling-redirect" className="mb-1 block text-xs font-medium text-zinc-500">
              המבטחת הנכונה (חובה)
            </label>
            <select
              id="handling-redirect"
              value={redirectTo}
              onChange={(e) => setRedirectTo(e.target.value)}
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm"
            >
              <option value="">בחרו מבטחת…</option>
              {INSURERS.filter((i) => i.key !== currentInsurer).map((i) => (
                <option key={i.key} value={i.key}>{i.label}</option>
              ))}
            </select>
          </div>
        )}

        {statusTarget && req.evidenceDoc && (
          <div className="mb-3">
            <label className="mb-1 block text-xs font-medium text-zinc-500">
              {EVIDENCE_LABEL[req.evidenceDoc]} (חובה)
            </label>
            {email && email.attachments.length > 0 && (
              <div className="mb-2 space-y-1">
                {email.attachments.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-sm text-zinc-700">
                    <input
                      type="radio"
                      name="evidence"
                      checked={evidence === a.id}
                      onChange={() => setEvidence(a.id)}
                    />
                    <span className="truncate" dir="auto">📎 {a.filename || "file"}</span>
                    <span className="shrink-0 text-xs text-zinc-400">{EMAIL_COPY.evidenceFromEmail}</span>
                  </label>
                ))}
                <label className="flex items-center gap-2 text-sm text-zinc-700">
                  <input
                    type="radio"
                    name="evidence"
                    checked={evidence === UPLOAD}
                    onChange={() => setEvidence(UPLOAD)}
                  />
                  {EMAIL_COPY.evidenceOther}
                </label>
              </div>
            )}
            {evidence === UPLOAD && (
              <input
                key={req.evidenceDoc}
                ref={fileRef}
                type="file"
                accept=".jpg,.jpeg,.png,.heic,.pdf"
                className="w-full text-sm"
              />
            )}
          </div>
        )}

        {takesPayment && (
          <div className="mb-3">
            <label htmlFor="handling-paid" className="mb-1 block text-xs font-medium text-zinc-500">
              {target === "partial_paid" ? "סה״כ שולם עד כה (₪) — רשות" : "סכום ששולם (₪) — רשות"}
            </label>
            <input
              id="handling-paid"
              value={paidAmount}
              onChange={(e) => setPaidAmount(e.target.value)}
              inputMode="decimal"
              dir="ltr"
              placeholder="0"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm"
            />
            {fromProposal && target === proposal!.target && proposal!.prefill.payment != null && (
              <p className="mt-1 text-xs font-medium text-blue-700">
                {EMAIL_COPY.paymentBreakdown(
                  formatILS(proposal!.prefill.payment),
                  formatILS(Number(proposal!.prefill.paidTotal)),
                )}
              </p>
            )}
            {(demandAmount != null || paidSoFar != null) && (
              <p className="mt-1 text-xs text-zinc-500">
                {demandAmount != null && `סכום הדרישה: ${formatILS(demandAmount)}`}
                {demandAmount != null && paidSoFar != null && " · "}
                {paidSoFar != null && `שולם עד כה: ${formatILS(paidSoFar)}`}
              </p>
            )}
          </div>
        )}

        {target === "close" && (
          <div className="mb-3 space-y-1">
            {CLOSE_OPTIONS.map((o) => (
              <label key={o.value} className="flex items-center gap-2 text-sm text-zinc-700">
                <input
                  type="radio"
                  name="close-reason"
                  value={o.value}
                  checked={closeReason === o.value}
                  onChange={() => setCloseReason(o.value)}
                />
                {o.label}
              </label>
            ))}
          </div>
        )}

        {target && target !== "revert" && (
          <div className="mb-3">
            <label htmlFor="handling-note" className="mb-1 block text-xs font-medium text-zinc-500">
              {target === "docs_requested"
                ? "מה המבטחת ביקשה? (חובה)"
                : target === "redirect"
                  ? "למה? (רשות — למשל: הכשרה השיבה שהלקוח לא מבוטח אצלה)"
                : target === "appeal"
                  ? "סיבת הערעור (חובה)"
                  : "הערה (רשות)"}
            </label>
            <textarea
              id="handling-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={email && target === "docs_requested" ? 5 : 2}
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm"
            />
          </div>
        )}

        {statusTarget && req.lawyer && (
          <div className="mb-3 space-y-2">
            <input
              value={lawyerName}
              onChange={(e) => setLawyerName(e.target.value)}
              placeholder="שם עורך הדין (חובה)"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm"
            />
            <input
              value={lawyerPhone}
              onChange={(e) => setLawyerPhone(e.target.value)}
              placeholder="טלפון"
              dir="ltr"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm"
            />
            <input
              value={lawyerEmail}
              onChange={(e) => setLawyerEmail(e.target.value)}
              placeholder="אימייל"
              dir="ltr"
              className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm"
            />
          </div>
        )}

        {error && (
          <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm text-zinc-600 hover:bg-zinc-100"
          >
            ביטול
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!target || busy}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
          >
            {busy ? "מעדכן…" : "עדכון"}
          </button>
        </div>
      </div>
    </div>
  );
}
