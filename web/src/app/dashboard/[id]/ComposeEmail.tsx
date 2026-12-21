"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { EMAIL_COPY as C } from "@/lib/email/copy";
import { displaySubject } from "@/lib/email/display";
import { docLabel } from "@/lib/claims/doc-labels";
import { mergeUploaded, splitBySend, type ComposeDocument } from "@/lib/email/compose-files";
import ReplacedNote from "./ReplacedNote";

export type { ComposeDocument };
export type ComposeMode =
  | { replyTo: { emailId: string; to: string; subject: string } }
  | { new: { recipients: string[]; defaultRecipient: string | null } };

type Props = {
  claimId: string;
  mode: ComposeMode;
  documents: ComposeDocument[];
  sentCutoff: string | null; // the insurer last got the whole claim (compose-files.ts)
  knownDocIds: string[]; // every document id on the claim, replaced ones included
  showCompletions: boolean; // handlingEffective === "docs_requested"
  ccLabel: string | null; // business mailbox, for "עותק ל:"
  // A reminder to a silent insurer: the text starts written, and the send is marked
  // as one (the route counts it and moves the follow-up a week on).
  initialBody?: string;
  nudge?: boolean;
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
  const [body, setBody] = useState(p.initialBody ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [completions, setCompletions] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After a send that may have gone out (409, 500 sent:true, completions skipped) the
  // form must not invite another one.
  const [done, setDone] = useState<string | null>(null);
  // Files uploaded from this form: stored on the claim (POST /documents, auto-typed)
  // and checked for this email. What each replaced is shown with an undo.
  const [uploaded, setUploaded] = useState<ComposeDocument[]>([]);
  const [replacedBy, setReplacedBy] = useState<Record<string, { type: string; ids: { id: string }[] }>>({});
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const listed = mergeUploaded(
    p.documents,
    uploaded,
    new Set(p.documents.map((d) => d.id)),
    new Set(p.knownDocIds),
  );
  const listedIds = new Set(listed.map((d) => d.id));
  const uploadedIds = new Set(uploaded.map((d) => d.id));
  const { since, sent } = splitBySend(listed, p.sentCutoff);
  // Only files still on the list go out: one a newer upload replaced has dropped off.
  const toSend = picked.filter((id) => listedIds.has(id));

  const canSend =
    !sending && !done && uploading === 0 && body.trim() !== "" && (!!reply || recipient !== "");

  async function attach(files: File[]) {
    setUploadError(null);
    for (const file of files) {
      setUploading((n) => n + 1);
      const fd = new FormData();
      fd.append("type", "auto");
      fd.append("file", file);
      const res = await fetch(`/api/claims/${p.claimId}/documents`, { method: "POST", body: fd }).catch(() => null);
      const json = (await res?.json().catch(() => null)) as
        | { id?: string; type?: string; error?: string; replaced?: { id: string }[] }
        | null;
      setUploading((n) => n - 1);
      if (!res?.ok || !json?.id || !json.type) {
        setUploadError(json?.error ?? C.uploadFailed);
        continue;
      }
      const doc = { id: json.id, label: docLabel(json.type) + C.newFileSuffix, uploadedAt: new Date().toISOString() };
      setUploaded((cur) => [doc, ...cur]);
      setPicked((cur) => [...cur, doc.id]);
      if (json.replaced?.length) setReplacedBy((cur) => ({ ...cur, [doc.id]: { type: json.type!, ids: json.replaced! } }));
    }
    if (fileRef.current) fileRef.current.value = "";
    router.refresh(); // the checklist and files tab pick the new file up
  }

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
        documentIds: toSend,
        completions: p.showCompletions && toSend.length > 0 ? completions : undefined,
        nudge: p.nudge ? true : undefined,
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
    const msg = typeof data?.error === "string" ? data.error : C.claimSendUncertain;
    if (res?.status === 409 || (res?.status === 500 && data?.sent)) {
      // It may already be out: show what the server said, refresh, no resend.
      router.refresh();
      setError(msg);
      setDone(msg);
      return;
    }
    // 400/404/502/network: the same key stays, so a retry cannot double-send. A 502 or a
    // lost response may already be with the insurer, so it never reads as "not sent".
    setError(res && res.status < 500 && typeof data?.error === "string" ? data.error : C.claimSendUncertain);
  }

  function fileRow(d: ComposeDocument) {
    const rep = uploadedIds.has(d.id) ? replacedBy[d.id] : undefined;
    return (
      <div key={d.id}>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={picked.includes(d.id)}
            onChange={() => toggle(d.id)}
            disabled={sending || !!done}
          />
          <span>{d.label}</span>
        </label>
        {rep && <span className="ms-6 block"><ReplacedNote claimId={p.claimId} type={rep.type} replaced={rep.ids} /></span>}
      </div>
    );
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
          <p className="font-medium text-ink">
            {C.replyToLabel}<bdi dir="ltr">{reply.to}</bdi>
          </p>
          <p className="truncate text-xs text-muted" dir="auto">{displaySubject(reply.subject)}</p>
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
        rows={p.initialBody ? 10 : 5}
        dir="auto"
        aria-label={C.bodyLabel}
        className="w-full rounded-lg border border-line p-2 text-sm"
      />
      <div className="space-y-1">
        <input
          ref={fileRef}
          type="file"
          multiple
          accept="image/*,application/pdf,.heic"
          className="hidden"
          onChange={(e) => void attach(Array.from(e.target.files ?? []))}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={sending || !!done}
          className="rounded-lg border border-brand/30 px-3 py-1 text-xs font-medium text-brand hover:bg-brand-soft disabled:opacity-50"
        >
          ＋ {C.attachFromComputer}
        </button>
        {uploading > 0 && <p className="text-xs text-muted">{C.uploadingFile}</p>}
        {uploadError && <p role="alert" className="text-xs text-red-700">{uploadError}</p>}
      </div>
      {since.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-ink">{p.sentCutoff ? C.filesSinceSend : C.filesFromClaim}</legend>
          {since.map((d) => fileRow(d))}
        </fieldset>
      )}
      {sent.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted">{C.filesAlreadySent} ({sent.length})</summary>
          <div className="mt-1 space-y-1">{sent.map((d) => fileRow(d))}</div>
        </details>
      )}
      {p.showCompletions && toSend.length > 0 && (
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
