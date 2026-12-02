"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { SUBMISSION_COPY as C } from "@/lib/submission/copy";
import { validRecipient } from "@/lib/submission/confirm";
import { EMAIL_COPY as E } from "@/lib/email/copy";
import { MAX_BODY_CHARS } from "@/lib/email/send";

export type SubmissionView = {
  insurerKey: string | null;
  recipient: string | null; // verified directory address, else null
  subject: string;
  body: string;
  attachments: { label: string; url: string | null }[];
};

type Props = {
  claimId: string;
  submission: SubmissionView;
  // `address`: the directory's claims address for this claim's track, when we have one.
  insurers: { key: string; label: string; address?: string | null }[];
  // third_party_report only: choosing the insurer saves it as the at-fault insurer right
  // away (re-addressing the demand letter and closing "להשיג פרטי מבטח צד ג'"), instead
  // of only at the final confirm.
  saveInsurerOnChange?: boolean;
  // Labels of blocking documents still missing from the file (milestones excluded).
  // Non-empty → the panel warns, and both confirm steps name what is missing.
  missing?: string[];
  // The demand amount to start from: the one already on the claim, else the demand
  // letter's total. Editable; left as is, it is what gets recorded.
  demandDefault?: number | null;
  // Sending from the app. Off → the panel is prepare-and-confirm only, as before.
  direct: { enabled: boolean; fromAddress: string | null; ccAddress: string | null };
};

// Copy button with clipboard → select-text fallback (older desktop webviews
// reject navigator.clipboard; silently doing nothing is the bug we avoid).
function CopyField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      ref.current?.focus();
      ref.current?.select();
    }
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-medium text-zinc-500">{label}</span>
        <button
          type="button"
          onClick={copy}
          className="rounded bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700 hover:bg-zinc-200"
        >
          {copied ? C.copied : C.copy}
        </button>
      </div>
      <textarea
        ref={ref}
        readOnly
        value={value}
        rows={value.includes("\n") ? Math.min(value.split("\n").length + 1, 14) : 1}
        className={`w-full resize-none rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-800 ${mono ? "font-mono" : ""}`}
        dir="rtl"
      />
    </div>
  );
}

export default function SubmissionPanel({
  claimId, submission, insurers, saveInsurerOnChange, missing = [], demandDefault, direct,
}: Props) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [insurerKey, setInsurerKey] = useState(submission.insurerKey ?? "");
  const [recipient, setRecipient] = useState(submission.recipient ?? "");
  const [demand, setDemand] = useState(demandDefault != null ? String(demandDefault) : "");
  const [asking, setAsking] = useState(false);
  const [askingOutside, setAskingOutside] = useState(false);
  const [confirming, setConfirming] = useState(false); // the direct send's confirm step
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The clerk's own wording for the direct send. null → the generated text, which
  // keeps following the claim. `base` is the generated text the edit started from:
  // when the claim changes under an edit (a document added), the edit is kept and
  // the clerk is told its attachment list may be out of date.
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
  const bodyText = draft?.text ?? submission.body;
  const edited = draft !== null && draft.text !== submission.body;
  const draftStale = edited && draft.base !== submission.body;
  const bodyValid = !edited || (!!bodyText.trim() && bodyText.length <= MAX_BODY_CHARS);

  const recipientValid = !!validRecipient(recipient);
  const addressOf = (key: string) => insurers.find((i) => i.key === key)?.address ?? null;
  // Manual entry is needed only when the chosen insurer has no directory address.
  const manualRecipient = !addressOf(insurerKey);

  async function chooseInsurer(key: string) {
    const previous = addressOf(insurerKey) ?? "";
    setInsurerKey(key);
    // Follow the directory unless the clerk typed an address of their own.
    if (!recipient.trim() || recipient.trim() === previous) setRecipient(addressOf(key) ?? "");
    if (!saveInsurerOnChange || !key) return;
    setError(null);
    const res = await fetch(`/api/claims/${claimId}/demand-form`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ at_fault_insurer: key }),
    }).catch(() => null);
    if (!res?.ok) {
      setError(C.insurerSaveFailed);
      return;
    }
    startTransition(() => router.refresh());
  }
  const incomplete = missing.length > 0;
  const missingList = missing.join(" · ");

  // The amount first: a mistyped number should stop here, before anything is sent
  // or marked sent. Left empty, nothing is recorded and it can be added later.
  async function saveDemand(): Promise<boolean> {
    if (!demand.trim()) return true;
    const res = await fetch(`/api/claims/${claimId}/amounts`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ demand_amount: demand }),
    });
    if (res.ok) return true;
    const data = await res.json().catch(() => null);
    setError(data?.error ?? "שמירת הסכום נכשלה — נסו שוב");
    return false;
  }

  async function sendDirect() {
    setBusy(true);
    setError(null);
    if (!(await saveDemand())) {
      setBusy(false);
      setConfirming(false);
      return;
    }
    const res = await fetch(`/api/claims/${claimId}/submission/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipient: recipient.trim(),
        confirmed: true,
        ...(insurerKey ? { insurerKey } : {}),
        ...(edited ? { body: bodyText } : {}),
      }),
    }).catch(() => null);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      setError(data?.error ?? E.sendFailed);
      setBusy(false);
      setConfirming(false);
      // The message went out but the claim could not be marked: show the claim as it now is.
      if (data?.sent) startTransition(() => router.refresh());
      return;
    }
    startTransition(() => router.refresh());
  }

  async function confirmSent(outsideApp = false) {
    setBusy(true);
    setError(null);
    if (!(await saveDemand())) {
      setBusy(false);
      setAsking(false);
      setAskingOutside(false);
      return;
    }
    const res = await fetch(`/api/claims/${claimId}/submission`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(outsideApp
          ? { outsideApp: true }
          : { recipient: recipient.trim(), subject: submission.subject }),
        ...(insurerKey ? { insurerKey } : {}),
      }),
    }).catch(() => null);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      setError(data?.error ?? "השמירה נכשלה — נסו שוב");
      setBusy(false);
      setAsking(false);
      setAskingOutside(false);
      return;
    }
    startTransition(() => router.refresh());
  }

  // "I sent it myself" — the prepare-and-confirm action.
  const manualConfirm = asking ? (
      <div className="flex items-center gap-3 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2">
        <span className="text-sm font-medium text-teal-900">
          {C.confirmAsk}
          {incomplete && (
            <span className="mt-0.5 block font-normal text-amber-800">
              {C.missingAsk} ({missingList})
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={() => confirmSent()}
          disabled={busy}
          className="rounded-lg bg-teal-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
        >
          {incomplete ? C.confirmYesAnyway : C.confirmYes}
        </button>
        <button
          type="button"
          onClick={() => setAsking(false)}
          disabled={busy}
          className="rounded-lg px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100"
        >
          {C.confirmNo}
        </button>
      </div>
    ) : (
      <button
        type="button"
        onClick={() => setAsking(true)}
        disabled={!recipientValid}
        className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-40"
        title={recipientValid ? undefined : C.invalidRecipient}
      >
        {C.confirm}
      </button>
    );

  // The claim reached the insurer some other way: mark it sent, no email, no recipient.
  const outsideConfirm = askingOutside ? (
    <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
      <p className="text-sm font-medium text-zinc-900">{C.outsideAsk}</p>
      <p className="text-xs text-zinc-500">{C.outsideHint}</p>
      {incomplete && (
        <p className="text-xs text-amber-800">
          {C.missingAsk} ({missingList})
        </p>
      )}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => confirmSent(true)}
          disabled={busy}
          className="rounded-lg bg-teal-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
        >
          {C.outsideYes}
        </button>
        <button
          type="button"
          onClick={() => setAskingOutside(false)}
          disabled={busy}
          className="rounded-lg px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100"
        >
          {C.confirmNo}
        </button>
      </div>
    </div>
  ) : (
    <button
      type="button"
      onClick={() => {
        setError(null);
        setAskingOutside(true);
      }}
      className="block text-sm font-medium text-teal-700 underline-offset-2 hover:underline"
    >
      {C.outsideLink}
    </button>
  );

  return (
    <section className="rounded-2xl border border-teal-200 bg-white p-5">
      <h2 className="text-lg font-semibold text-zinc-900">{C.title}</h2>
      <p className="mb-4 mt-1 text-sm text-zinc-500">{C.subtitle}</p>
      {incomplete && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span className="font-semibold">{C.missingTitle}</span> {missingList}
        </p>
      )}

      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="sub-insurer" className="mb-1 block text-xs font-medium text-zinc-500">
              {C.insurerLabel}
            </label>
            <select
              id="sub-insurer"
              value={insurerKey}
              onChange={(e) => chooseInsurer(e.target.value)}
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm"
            >
              <option value="">{C.insurerPlaceholder}</option>
              {insurers.map((i) => (
                <option key={i.key} value={i.key}>
                  {i.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sub-recipient" className="mb-1 block text-xs font-medium text-zinc-500">
              {C.recipientLabel}
            </label>
            <input
              id="sub-recipient"
              type="email"
              dir="ltr"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="claims@..."
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm"
            />
            {manualRecipient && (
              <p className="mt-1 text-xs text-amber-700">{C.recipientManualHint}</p>
            )}
          </div>
        </div>

        {!direct.enabled && (
          <>
            <CopyField label={C.subjectLabel} value={submission.subject} />
            <CopyField label={C.bodyLabel} value={submission.body} />
          </>
        )}

        {/* Direct send: the text is editable right here, before any button — the
            confirm step opens only with a valid recipient, and an edit hidden behind
            it reads as "cannot be edited". */}
        {direct.enabled && (
          <div>
            <div className="mb-1 flex items-center justify-between gap-3">
              <label htmlFor="sub-body" className="text-xs font-medium text-zinc-500">
                {E.confirmBody}
              </label>
              {edited && (
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  disabled={busy}
                  className="text-xs font-medium text-teal-700 hover:underline"
                >
                  {E.confirmBodyReset}
                </button>
              )}
            </div>
            <textarea
              id="sub-body"
              dir="rtl"
              value={bodyText}
              onChange={(e) => setDraft({ base: draft?.base ?? submission.body, text: e.target.value })}
              disabled={busy}
              rows={Math.min(Math.max(bodyText.split("\n").length + 1, 6), 14)}
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800"
            />
            {!bodyValid && (
              <p className="mt-1 text-xs text-red-700">{bodyText.trim() ? E.bodyTooLong : E.emptyBody}</p>
            )}
            {draftStale && <p className="mt-1 text-xs text-amber-700">{E.confirmBodyStale}</p>}
          </div>
        )}

        <div>
          <span className="mb-1 block text-xs font-medium text-zinc-500">
            {C.attachmentsLabel} ({submission.attachments.length})
          </span>
          <ul className="space-y-1">
            {submission.attachments.map((a, i) => (
              <li key={i} className="flex items-center justify-between rounded-lg border border-zinc-100 bg-zinc-50 px-3 py-1.5 text-sm">
                <span className="text-zinc-700">{a.label}</span>
                {a.url ? (
                  <a
                    href={a.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    הורדה ↗
                  </a>
                ) : (
                  <span className="text-xs text-red-500">קישור לא זמין</span>
                )}
              </li>
            ))}
          </ul>
        </div>

        <div className="max-w-xs">
          <label htmlFor="sub-demand" className="mb-1 block text-xs font-medium text-zinc-500">
            {C.demandLabel}
          </label>
          <input
            id="sub-demand"
            value={demand}
            onChange={(e) => setDemand(e.target.value)}
            inputMode="decimal"
            dir="ltr"
            placeholder="0"
            className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-sm"
          />
          <p className="mt-1 text-xs text-zinc-400">{C.demandHint}</p>
        </div>

        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        {direct.enabled ? (
          <>
            {confirming ? (
              <div className="space-y-3 rounded-xl border border-teal-200 bg-teal-50 p-4">
                <h3 className="text-sm font-semibold text-teal-900">{E.confirmTitle}</h3>
                {incomplete && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <span className="font-semibold">{C.missingAsk}</span> {missingList}
                  </p>
                )}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
                  <dt className="text-zinc-500">{E.confirmTo}</dt>
                  <dd className="break-all font-medium text-zinc-900">
                    <bdi dir="ltr">{recipient.trim()}</bdi>
                  </dd>
                  <dt className="text-zinc-500">{E.confirmCc}</dt>
                  <dd className="break-all text-zinc-800">
                    {direct.ccAddress ? <bdi dir="ltr">{direct.ccAddress}</bdi> : E.confirmNoCc}
                  </dd>
                  {direct.fromAddress && (
                    <>
                      <dt className="text-zinc-500">{E.confirmFrom}</dt>
                      <dd className="break-all text-zinc-800">
                        <bdi dir="ltr">{direct.fromAddress}</bdi>
                      </dd>
                    </>
                  )}
                  <dt className="text-zinc-500">{E.confirmSubject}</dt>
                  <dd className="text-zinc-800">{submission.subject}</dd>
                  <dt className="text-zinc-500">{E.confirmAttachments}</dt>
                  <dd className="text-zinc-800">
                    {submission.attachments.length === 0
                      ? "—"
                      : submission.attachments.map((a) => a.label).join(" · ")}
                  </dd>
                </dl>
                {/* What will go out — edited above, in the panel, not here. */}
                <p dir="rtl" className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg border border-teal-100 bg-white px-3 py-2 text-sm text-zinc-700">
                  {bodyText}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={sendDirect}
                    disabled={busy || !bodyValid}
                    className="rounded-lg bg-teal-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
                  >
                    {busy ? E.sending : incomplete ? C.sendAnyway : E.confirmYes}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    disabled={busy}
                    className="rounded-lg px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100"
                  >
                    {E.confirmNo}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setConfirming(true);
                }}
                disabled={!recipientValid || !bodyValid}
                className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-40"
                title={recipientValid ? undefined : C.invalidRecipient}
              >
                {E.sendButton}
              </button>
            )}

            {/* The old flow stays reachable: send from your own mailbox, then mark it. */}
            <details className="rounded-xl border border-zinc-200 px-4 py-3">
              <summary className="cursor-pointer text-sm font-medium text-zinc-600">{E.manualTitle}</summary>
              <div className="mt-3 space-y-4">
                <CopyField label={C.subjectLabel} value={submission.subject} />
                <CopyField label={C.bodyLabel} value={bodyText} />
                {manualConfirm}
              </div>
            </details>
            {outsideConfirm}
          </>
        ) : (
          <>
            {manualConfirm}
            {outsideConfirm}
          </>
        )}
      </div>
    </section>
  );
}
