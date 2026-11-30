"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { OUTBOUND_MAX_BYTES } from "@/lib/email/budget";
import { EMAIL_COPY as C } from "@/lib/email/copy";

export type ComposeDocument = { id: string; label: string; sizeBytes: number | null };
export type ComposeMode =
  | { replyTo: { emailId: string; to: string; subject: string } }
  | { new: { recipients: string[]; defaultRecipient: string | null } };

type Props = {
  claimId: string;
  mode: ComposeMode;
  documents: ComposeDocument[];
  showCompletions: boolean; // handlingEffective === "docs_requested"
  ccLabel: string | null; // business mailbox, for "עותק ל:"
  onClose: () => void;
};

// A button that opens the compose form in place. The form (and so its idempotency key)
// exists only while open: closing and reopening is a new form with a new key.
export function ComposeLauncher({ label, ...rest }: Omit<Props, "onClose"> & { label: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <ComposeEmail {...rest} onClose={() => setOpen(false)} />;
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="rounded-lg border border-brand/30 bg-white px-3 py-1 text-xs font-medium text-brand hover:bg-brand-soft"
    >
      {label}
    </button>
  );
}

// Reply to an insurer's email, or a new email to an address already on the claim.
// Key contract (route.ts): ONE idempotency key per open form, kept across retries and
// edits until a 200 — a 502 may still have reached the insurer, so never re-mint it.
export default function ComposeEmail(p: Props) {
  const router = useRouter();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const inFlight = useRef(false);
  const reply = "replyTo" in p.mode ? p.mode.replyTo : null;
  const newMode = "new" in p.mode ? p.mode.new : null;

  const [recipient, setRecipient] = useState(() => {
    if (!newMode) return "";
    const d = newMode.defaultRecipient;
    return d && newMode.recipients.includes(d) ? d : (newMode.recipients[0] ?? "");
  });
  const [body, setBody] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [completions, setCompletions] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After a send that may have gone out (409, 500 sent:true, completions skipped) the
  // form must not invite another one.
  const [done, setDone] = useState<string | null>(null);

  const selectedSizes = p.documents.filter((d) => picked.includes(d.id)).map((d) => d.sizeBytes);
  const overBudget = selectedSizes.reduce<number>((s, n) => s + (n ?? 0), 0) > OUTBOUND_MAX_BYTES;
  const canSend = !sending && !done && body.trim() !== "" && (!!reply || recipient !== "");

  function toggle(id: string) {
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  async function send() {
    if (!canSend || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const res = await fetch(`/api/claims/${p.claimId}/emails/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(reply ? { replyTo: reply.emailId } : { recipient }),
        body,
        documentIds: picked,
        completions: p.showCompletions && picked.length > 0 ? completions : undefined,
        idempotencyKey,
        confirmed: true,
      }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as
      | { error?: string; sent?: boolean; completions?: string }
      | null;
    inFlight.current = false;
    setSending(false);

    if (res?.ok) {
      router.refresh();
      if (data?.completions === "skipped") setDone(C.completionsSkipped);
      else p.onClose();
      return;
    }
    const msg = typeof data?.error === "string" ? data.error : C.sendFailed;
    if (res?.status === 409 || (res?.status === 500 && data?.sent)) {
      // It may already be out: show what the server said, refresh, no resend.
      router.refresh();
      setError(msg);
      setDone(msg);
      return;
    }
    // 400/404/502/network: the same key stays, so a retry cannot double-send.
    setError(msg);
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="space-y-3 rounded-xl border border-brand/30 bg-white p-3 text-sm"
    >
      {reply ? (
        <div className="space-y-0.5">
          <p className="font-medium text-ink">{C.replyTo(reply.to)}</p>
          <p className="text-xs text-muted" dir="auto">{reply.subject}</p>
        </div>
      ) : (
        <label className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{C.to}:</span>
          <select
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            disabled={sending || !!done}
            dir="ltr"
            className="rounded-lg border border-line bg-white px-2 py-1 text-xs"
          >
            {newMode!.recipients.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </label>
      )}
      {p.ccLabel && (
        <p className="text-xs text-muted">
          {C.copyTo} <bdi dir="ltr">{p.ccLabel}</bdi>
        </p>
      )}
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        disabled={sending || !!done}
        rows={5}
        dir="auto"
        className="w-full rounded-lg border border-line p-2 text-sm"
      />
      {p.documents.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-ink">{C.filesFromClaim}</legend>
          {p.documents.map((d) => (
            <label key={d.id} className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={picked.includes(d.id)}
                onChange={() => toggle(d.id)}
                disabled={sending || !!done}
              />
              <span>{d.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {overBudget && <p className="text-xs font-medium text-amber-700">{C.overBudgetWarn}</p>}
      {p.showCompletions && picked.length > 0 && (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={completions}
            onChange={(e) => setCompletions(e.target.checked)}
            disabled={sending || !!done}
          />
          <span>{C.completionsSent}</span>
        </label>
      )}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {done && !error && <p className="text-xs text-ink">{done}</p>}
      <div className="flex items-center gap-3">
        {!done && (
          <button
            type="submit"
            disabled={!canSend}
            className="rounded-lg bg-brand px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {sending ? C.sending : C.send}
          </button>
        )}
        <button
          type="button"
          onClick={p.onClose}
          disabled={sending}
          className="text-xs text-muted hover:text-ink hover:underline disabled:opacity-50"
        >
          {done ? C.close : C.confirmNo}
        </button>
      </div>
    </form>
  );
}
