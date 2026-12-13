"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { REF_LABEL } from "@/lib/email/insurer-ref";

type Key = keyof typeof REF_LABEL;

// The insurer's own claim and policy number (migration 022). Insurer system mail
// carries only these, so once one is here such mail is filed on this claim by itself.
// A claim number stated in insurer mail that ingest filed on the claim is saved by
// ingest itself when the field is empty (saveStatedNumber in lib/email/ingest.ts).
// Anything else the claim's insurer mail states ("מס' התביעה …") is only offered here.
export default function InsurerNumbersCard({
  claimId,
  values,
  suggested,
}: {
  claimId: string;
  values: Record<Key, string | null>;
  suggested: Record<Key, string | null>;
}) {
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-5">
      <h2 className="mb-1 text-base font-bold text-zinc-900">מספרים אצל המבטחת</h2>
      <p className="text-xs text-zinc-500">מיילים מהמבטחת עם אחד המספרים בנושא יתויקו לתיק הזה אוטומטית.</p>
      <div className="divide-y divide-zinc-100 text-sm">
        {(Object.keys(REF_LABEL) as Key[]).map((field) => (
          <RefRow key={field} claimId={claimId} field={field} value={values[field]} suggested={suggested[field]} />
        ))}
      </div>
    </section>
  );
}

function RefRow({
  claimId,
  field,
  value,
  suggested,
}: {
  claimId: string;
  field: Key;
  value: string | null;
  suggested: string | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the server saved, shown until the refreshed `value` prop arrives. On this
  // heavy page router.refresh() can take seconds, and showing the stale prop read as
  // "לא הוזן" right after a save, inviting a second entry (pilot, 2026-12-10).
  const [saved, setSaved] = useState<{ value: string | null } | null>(null);
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setSaved(null);
  }
  const shown = saved ? saved.value : value;

  async function put(next: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/claims/${claimId}/insurer-numbers`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: next }),
    });
    setBusy(false);
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      setError(typeof json.error === "string" ? json.error : "השמירה נכשלה");
      return false;
    }
    // The route answers with the stored (trimmed, or null when cleared) value.
    const stored = json[field];
    setSaved({ value: typeof stored === "string" ? stored : stored === null ? null : next.trim() || null });
    router.refresh();
    return true;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (await put(draft)) setEditing(false);
  }

  if (!editing) {
    return (
      <div className="py-2.5">
        <div className="flex items-baseline justify-between gap-4">
          <span className="shrink-0 text-zinc-500">{REF_LABEL[field]}</span>
          <span className="flex items-baseline gap-2">
            <span dir="ltr" className={shown === null ? "text-zinc-400" : "font-medium text-zinc-800"}>
              {shown ?? "לא הוזן"}
            </span>
            <button
              type="button"
              onClick={() => { setDraft(shown ?? ""); setEditing(true); }}
              className="text-xs font-medium text-brand hover:underline"
            >
              {shown === null ? "הוספה" : "עריכה"}
            </button>
          </span>
        </div>
        {shown === null && suggested && (
          <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
            <span>
              נמצא במייל מהמבטחת: <span dir="ltr" className="font-medium">{suggested}</span>
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => put(suggested)}
              className="shrink-0 font-medium text-brand hover:underline disabled:opacity-50"
            >
              {busy ? "שומר…" : "אישור"}
            </button>
          </div>
        )}
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <form onSubmit={save} className="py-2.5">
      <label className="block text-zinc-500" htmlFor={`ref-${field}`}>
        {REF_LABEL[field]}
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          id={`ref-${field}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          inputMode="numeric"
          dir="ltr"
          autoFocus
          maxLength={40}
          className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-brand"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
        >
          {busy ? "שומר…" : "שמירה"}
        </button>
        <button type="button" onClick={() => { setEditing(false); setError(null); }} className="text-xs text-zinc-500 hover:underline">
          ביטול
        </button>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </form>
  );
}
