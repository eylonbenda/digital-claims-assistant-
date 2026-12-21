"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { INSURER_DIRECTORY, claimsAddress } from "@/lib/submission/directory";
import { HANDLING_LABEL } from "@/lib/handling/copy";
import { EXISTING_STATUSES, type ExistingStatus, type ExistingType } from "@/lib/claims/existing";

const INPUT = "mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500";
const INSURERS = Object.entries(INSURER_DIRECTORY)
  .map(([key, e]) => ({ key, label: e.label }))
  .sort((a, b) => a.label.localeCompare(b.label, "he"));

// "תיק קיים": a claim already sent to the insurer before the business used Opentik —
// a row of the clerk's Excel. No link goes to the client. Lib: lib/claims/existing.ts.
export default function ExistingClaimForm({ onCancel }: { onCancel: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({
    client_name: "",
    client_phone: "",
    claim_type: "third_party_report" as ExistingType,
    insurer: "",
    recipient: "",
    sent_on: "",
    status: "sent" as ExistingStatus,
    our_plate: "",
    tp_plate: "",
    event_date: "",
    insurer_claim_number: "",
    demand_amount: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((cur) => ({ ...cur, [k]: e.target.value }));

  // Picking the insurer (or the track) fills the claims desk we know for it; the clerk
  // can always type the address she actually sent to.
  function defaultAddress(insurer: string, type: ExistingType): string {
    const entry = INSURER_DIRECTORY[insurer];
    return (entry && claimsAddress(entry, type === "own_policy" ? "own_policy" : "third_party")) ?? "";
  }
  function pickInsurer(e: React.ChangeEvent<HTMLSelectElement>) {
    const insurer = e.target.value;
    setF((cur) => ({ ...cur, insurer, recipient: defaultAddress(insurer, cur.claim_type) || cur.recipient }));
  }
  function pickType(type: ExistingType) {
    setF((cur) => ({ ...cur, claim_type: type, recipient: defaultAddress(cur.insurer, type) || cur.recipient }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/claims/existing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(f),
      });
      const json = (await res.json().catch(() => null)) as { id?: string; error?: string } | null;
      if (!res.ok || !json?.id) {
        setError(json?.error ?? "שגיאה בהוספת התיק");
        return;
      }
      router.push(`/dashboard/${json.id}`);
    } catch {
      setError("שגיאת רשת");
    } finally {
      setBusy(false);
    }
  }

  const tp = f.claim_type === "third_party_report";
  return (
    <form onSubmit={submit} className="max-h-[80vh] space-y-3 overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-5">
      <div>
        <h2 className="font-semibold text-zinc-800">תיק שכבר נשלח למבטחת</h2>
        <p className="mt-1 text-xs text-zinc-500">לתיקים פתוחים שנשלחו לפני אופנטיק. לא נשלח קישור ללקוח.</p>
      </div>

      <label className="block">
        <span className="text-sm text-zinc-600">שם הלקוח *</span>
        <input required value={f.client_name} onChange={set("client_name")} className={INPUT} />
      </label>
      <label className="block">
        <span className="text-sm text-zinc-600">טלפון הלקוח</span>
        <input type="tel" value={f.client_phone} onChange={set("client_phone")} placeholder="אופציונלי" className={INPUT} />
      </label>

      <fieldset className="flex gap-4 text-sm">
        <legend className="mb-1 text-sm text-zinc-600">סוג התביעה</legend>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={tp} onChange={() => pickType("third_party_report")} />
          צד ג׳ (דוח פרטי)
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={!tp} onChange={() => pickType("own_policy")} />
          פוליסת הלקוח
        </label>
      </fieldset>

      <label className="block">
        <span className="text-sm text-zinc-600">{tp ? "המבטחת של הצד האשם *" : "המבטחת של הלקוח *"}</span>
        <select required value={f.insurer} onChange={pickInsurer} className={INPUT}>
          <option value="">בחירה…</option>
          {INSURERS.map((i) => (
            <option key={i.key} value={i.key}>{i.label}</option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-sm text-zinc-600">כתובת המייל שאליה נשלחה התביעה *</span>
        <input required type="email" dir="ltr" value={f.recipient} onChange={set("recipient")} className={INPUT} />
        <span className="mt-0.5 block text-xs text-zinc-500">לכאן יישלחו התזכורות.</span>
      </label>
      <label className="block">
        <span className="text-sm text-zinc-600">מתי נשלחה *</span>
        <input required type="date" value={f.sent_on} onChange={set("sent_on")} className={INPUT} />
      </label>
      <label className="block">
        <span className="text-sm text-zinc-600">איפה התביעה עומדת עכשיו *</span>
        <select value={f.status} onChange={set("status")} className={INPUT}>
          {EXISTING_STATUSES.map((s) => (
            <option key={s} value={s}>{HANDLING_LABEL[s]}</option>
          ))}
        </select>
      </label>

      <details className="rounded-lg border border-zinc-200 p-3">
        <summary className="cursor-pointer text-sm text-zinc-700">פרטים נוספים (אופציונלי)</summary>
        <div className="mt-2 space-y-3">
          <label className="block">
            <span className="text-sm text-zinc-600">מספר הרכב של הלקוח</span>
            <input inputMode="numeric" value={f.our_plate} onChange={set("our_plate")} className={INPUT} />
          </label>
          {tp && (
            <label className="block">
              <span className="text-sm text-zinc-600">מספר הרכב של הצד האשם</span>
              <input inputMode="numeric" value={f.tp_plate} onChange={set("tp_plate")} className={INPUT} />
            </label>
          )}
          <label className="block">
            <span className="text-sm text-zinc-600">תאריך האירוע</span>
            <input type="date" value={f.event_date} onChange={set("event_date")} className={INPUT} />
          </label>
          <label className="block">
            <span className="text-sm text-zinc-600">מספר התביעה אצל המבטחת</span>
            <input value={f.insurer_claim_number} onChange={set("insurer_claim_number")} className={INPUT} />
          </label>
          <label className="block">
            <span className="text-sm text-zinc-600">סכום הדרישה (₪)</span>
            <input inputMode="decimal" value={f.demand_amount} onChange={set("demand_amount")} className={INPUT} />
          </label>
        </div>
      </details>

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "מוסיף…" : "הוספת התיק"}
        </button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-50">
          ביטול
        </button>
      </div>
    </form>
  );
}
