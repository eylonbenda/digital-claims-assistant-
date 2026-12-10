"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatPlate } from "@/lib/intake/intake";
import DeleteClaimButton from "./DeleteClaimButton";

export type MergeTarget = { id: string; label: string };

// A car the workshop photographed (claims.intake_pending, migration 023). The clerk
// either opens it as a claim, joins it to the claim it belongs to, or deletes it.
// Spec: docs/garage-photo-intake.md (Part B).
export default function IntakeConfirm({
  claimId,
  plate,
  photoCount,
  receivedAt,
  targets,
}: {
  claimId: string;
  plate: string | null;
  photoCount: number;
  receivedAt: string;
  targets: MergeTarget[];
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(url: string, method: string, body: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res?.ok) {
      const json = res ? await res.json().catch(() => ({})) : {};
      setError(typeof (json as { error?: unknown }).error === "string" ? (json as { error: string }).error : "הפעולה נכשלה. נסו שוב.");
      setBusy(false);
      return false;
    }
    return true;
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (await send(`/api/claims/${claimId}/intake`, "PATCH", { client_name: name, client_phone: phone })) {
      setBusy(false);
      router.refresh();
    }
  }

  async function merge() {
    if (!target) return;
    const label = targets.find((t) => t.id === target)?.label ?? "";
    if (!window.confirm(`להעביר את ${photoCount} התמונות לתיק "${label}" ולמחוק את הרכב מהרשימה?`)) return;
    if (await send(`/api/claims/${claimId}/intake/merge`, "POST", { target_id: target })) {
      // replace: Back must not land on the intake that no longer exists.
      router.replace(`/dashboard/${target}?tab=files`);
      router.refresh();
    }
  }

  return (
    <section className="mb-6 rounded-2xl border border-amber-300 bg-amber-50 p-5">
      <h2 className="text-lg font-bold text-zinc-900">
        רכב שהתקבל במוסך{plate ? <> · <bdi dir="ltr">{formatPlate(plate)}</bdi></> : null}
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        {photoCount} תמונות · {new Date(receivedAt).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}.
        עדיין לא תיק: אין לקוח, אין משימות, והלקוח לא קיבל קישור.
      </p>

      <form onSubmit={confirm} className="mt-4 space-y-3">
        <h3 className="text-sm font-semibold text-zinc-800">זו תביעה — פתיחת תיק</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block text-zinc-600">שם הלקוח</span>
            <input value={name} onChange={(e) => setName(e.target.value)} required className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-zinc-600">טלפון (לשליחת הקישור ללקוח)</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" dir="ltr" className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-right" />
          </label>
        </div>
        <button type="submit" disabled={busy || !name.trim()} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50">
          פתיחת תיק
        </button>
      </form>

      {targets.length > 0 && (
        <div className="mt-5 border-t border-amber-200 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-800">שייך לתיק קיים</h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              aria-label="תיק קיים"
              className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">בחרו תיק…</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
            <button type="button" onClick={merge} disabled={busy || !target} className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm text-zinc-800 hover:bg-zinc-50 disabled:opacity-50">
              העברת התמונות
            </button>
          </div>
        </div>
      )}

      <div className="mt-5 flex items-center gap-2 border-t border-amber-200 pt-4 text-sm text-zinc-600">
        <span>לא תביעה (טיפול רגיל, צולם בטעות)?</span>
        <DeleteClaimButton claimId={claimId} clientName={null} fileCount={photoCount} />
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </section>
  );
}
