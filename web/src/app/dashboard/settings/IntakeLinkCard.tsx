"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// The workshop's capture link (/i/<token>, migration 023): issue, copy, send,
// replace, turn off. Spec: docs/garage-photo-intake.md (Part B).
export default function IntakeLinkCard({ url }: { url: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function call(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/agents/me/intake-link", { method }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError("הפעולה נכשלה. נסו שוב.");
      return;
    }
    router.refresh();
  }

  function rotate() {
    if (!window.confirm("להחליף את הקישור? הקישור הנוכחי יפסיק לעבוד, וצריך לשלוח את החדש לטלפון במוסך.")) return;
    void call("POST");
  }

  function disable() {
    if (!window.confirm("לכבות את קישור הצילום? מי שמחזיק אותו לא יוכל לצלם יותר.")) return;
    void call("DELETE");
  }

  async function copy() {
    if (!url) return;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const whatsapp = url
    ? `https://wa.me/?text=${encodeURIComponent(`קישור לצילום רכבים שנכנסים למוסך — לשמור במסך הבית:\n${url}`)}`
    : null;

  return (
    <section className="rounded-2xl border border-line bg-white p-5">
      <h2 className="text-lg font-bold text-ink">קישור צילום למוסך</h2>
      <p className="mt-1 text-sm text-muted">
        לטלפון של מי שמקבל את הרכבים במוסך. מקלידים מספר רישוי ומצלמים — בלי שם משתמש וסיסמה. התמונות
        מצטרפות לתיק פתוח עם אותו מספר רישוי, או מופיעות אצלכם ברשימה כ״רכב שהתקבל״. הקישור לא מציג
        שום תיק או פרט של לקוח.
      </p>

      {url ? (
        <div className="mt-4 space-y-3">
          <input
            readOnly
            dir="ltr"
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="קישור צילום"
            className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-left text-sm text-zinc-700"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={copy} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800">
              {copied ? "הועתק ✓" : "העתקת הקישור"}
            </button>
            {whatsapp && (
              <a href={whatsapp} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-zinc-300 px-4 py-2 text-sm text-zinc-700 hover:bg-zinc-50">
                שליחה בוואטסאפ
              </a>
            )}
            <button type="button" onClick={rotate} disabled={busy} className="rounded-lg px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50 disabled:opacity-50">
              החלפת קישור
            </button>
            <button type="button" onClick={disable} disabled={busy} className="rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50">
              כיבוי
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void call("POST")}
          disabled={busy}
          className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
        >
          {busy ? "יוצר…" : "יצירת קישור צילום"}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </section>
  );
}
