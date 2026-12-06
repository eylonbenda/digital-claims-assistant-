"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// The read-only link for the appraiser (/s/<token>, migration 020).
// Spec: docs/garage-photo-intake.md (Part A).
export default function ShareWithAppraiser({
  claimId,
  share,
  photoCount,
  closed,
}: {
  claimId: string;
  share: { url: string; expiresAt: string } | null;
  photoCount: number;
  closed: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function call(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/claims/${claimId}/share`, { method }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(method === "POST" ? "יצירת הקישור נכשלה. נסו שוב." : "ביטול הקישור נכשל. נסו שוב.");
      return;
    }
    router.refresh();
  }

  async function copy() {
    if (!share) return;
    await navigator.clipboard.writeText(share.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function revoke() {
    if (!window.confirm("לבטל את הקישור? מי שקיבל אותו לא יוכל לפתוח אותו יותר.")) return;
    void call("DELETE");
  }

  // Nothing to offer on a closed claim that has no link left to cancel.
  if (closed && !share) return null;

  const whatsapp = share
    ? `https://wa.me/?text=${encodeURIComponent(`תמונות הרכב לשמאות:\n${share.url}`)}`
    : null;

  return (
    <section className="mb-6 rounded-2xl border border-zinc-200 bg-white p-5">
      <h2 className="text-lg font-semibold text-zinc-900">שיתוף עם שמאי</h2>
      <p className="mt-1 text-sm text-zinc-500">
        קישור לצפייה בלבד, בלי התחברות. השמאי רואה רק את תמונות הרכב ואת פרטי הרכב — לא תעודת זהות,
        רישיונות או פרטי הלקוח — ויכול להעלות דרכו את הדוח ישירות לתיק.
      </p>

      {photoCount === 0 && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          אין עדיין תמונות רכב בתיק. תמונות שיתווספו יופיעו בקישור אוטומטית.
        </p>
      )}

      {share ? (
        <div className="mt-4 space-y-3">
          <input
            readOnly
            dir="ltr"
            value={share.url}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="קישור לשמאי"
            className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-left text-sm text-zinc-700"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={copy}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              {copied ? "הועתק ✓" : "העתקת הקישור"}
            </button>
            {whatsapp && (
              <a
                href={whatsapp}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-zinc-300 px-4 py-2 text-sm text-zinc-700 hover:bg-zinc-50"
              >
                שליחה בוואטסאפ
              </a>
            )}
            <button
              type="button"
              onClick={revoke}
              disabled={busy}
              className="rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50"
            >
              ביטול הקישור
            </button>
          </div>
          <p className="text-xs text-zinc-500">
            תקף עד {new Date(share.expiresAt).toLocaleDateString("he-IL")}.
          </p>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void call("POST")}
          disabled={busy}
          className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
        >
          {busy ? "יוצר…" : "יצירת קישור לשמאי"}
        </button>
      )}

      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </section>
  );
}
