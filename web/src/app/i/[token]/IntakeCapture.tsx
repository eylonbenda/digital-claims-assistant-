"use client";

import { useRef, useState } from "react";
import { compressImage } from "@/lib/images/compress";
import { runPool } from "@/lib/files/pool";
import { formatPlate, parseIntakePlate } from "@/lib/intake/intake";

type Shot = { key: string; file: File; preview: string; state: "uploading" | "done" | "failed"; error?: string; docId?: string };

const PARALLEL = 3;
const NETWORK = "אין חיבור — נסו שוב";

async function errorOf(res: Response | null): Promise<string> {
  if (!res) return NETWORK;
  const json = await res.json().catch(() => ({}));
  return typeof (json as { error?: unknown }).error === "string" ? (json as { error: string }).error : "שגיאה — נסו שוב";
}

export default function IntakeCapture({ token, businessName }: { token: string; businessName: string | null }) {
  const [plateInput, setPlateInput] = useState("");
  const [plate, setPlate] = useState<string | null>(null); // digits, once the car is registered
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [finished, setFinished] = useState(false);
  // The appraiser link for the photos shot here; null when it couldn't be made.
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const patch = (key: string, next: Partial<Shot>) =>
    setShots((all) => all.map((s) => (s.key === key ? { ...s, ...next } : s)));

  async function startCar(e: React.FormEvent) {
    e.preventDefault();
    const digits = parseIntakePlate(plateInput);
    if (!digits) {
      setError("מספר רישוי לא תקין — 5 עד 8 ספרות");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/intake/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plate: digits }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(await errorOf(res));
      return;
    }
    setPlate(digits);
  }

  async function uploadOne(shot: Shot) {
    patch(shot.key, { state: "uploading", error: undefined });
    const body = new FormData();
    body.set("plate", plate!);
    body.set("file", await compressImage(shot.file));
    const res = await fetch(`/api/intake/${token}/photo`, { method: "POST", body }).catch(() => null);
    if (res?.ok) {
      const json = (await res.json().catch(() => ({}))) as { id?: unknown };
      patch(shot.key, { state: "done", docId: typeof json.id === "string" ? json.id : undefined });
    }
    else patch(shot.key, { state: "failed", error: await errorOf(res) });
  }

  async function addFiles(files: FileList | null) {
    const list = [...(files ?? [])];
    if (picker.current) picker.current.value = "";
    if (!list.length) return;
    const fresh: Shot[] = list.map((file) => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      preview: URL.createObjectURL(file),
      state: "uploading",
    }));
    setShots((all) => [...all, ...fresh]);
    await runPool(fresh, PARALLEL, uploadOne);
  }

  // "סיום": the link is made now, so the done screen can offer it as a plain link —
  // opening WhatsApp after an await would be eaten by the popup blocker.
  async function finish() {
    const docIds = shots.flatMap((s) => (s.state === "done" && s.docId ? [s.docId] : []));
    setBusy(true);
    setShareUrl(null);
    if (docIds.length) {
      const res = await fetch(`/api/intake/${token}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plate, doc_ids: docIds }),
      }).catch(() => null);
      const json = res?.ok ? ((await res.json().catch(() => ({}))) as { token?: unknown }) : {};
      if (typeof json.token === "string") setShareUrl(`${window.location.origin}/s/${json.token}`);
    }
    setBusy(false);
    setFinished(true);
  }

  function nextCar() {
    shots.forEach((s) => URL.revokeObjectURL(s.preview));
    setShots([]);
    setPlate(null);
    setPlateInput("");
    setFinished(false);
    setShareUrl(null);
    setError(null);
  }

  const uploading = shots.filter((s) => s.state === "uploading").length;
  const done = shots.filter((s) => s.state === "done").length;
  const failed = shots.filter((s) => s.state === "failed");

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-5 p-5">
      <header>
        <p className="text-sm text-zinc-500">{businessName ?? "צילום רכב"}</p>
        <h1 className="text-2xl font-bold text-zinc-900">
          {plate ? <bdi dir="ltr">{formatPlate(plate)}</bdi> : "רכב חדש"}
        </h1>
      </header>

      {!plate && (
        <form onSubmit={startCar} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-base font-medium text-zinc-800">מספר רישוי</span>
            <input
              value={plateInput}
              onChange={(e) => setPlateInput(e.target.value)}
              inputMode="numeric"
              autoComplete="off"
              dir="ltr"
              placeholder="12-345-67"
              autoFocus
              className="w-full rounded-xl border border-zinc-300 px-4 py-4 text-center text-2xl tracking-widest text-zinc-900"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-xl bg-blue-700 py-4 text-lg font-semibold text-white disabled:opacity-50"
          >
            {busy ? "רגע…" : "המשך לצילום"}
          </button>
        </form>
      )}

      {plate && !finished && (
        <>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => void addFiles(e.target.files)}
          />
          <button
            type="button"
            onClick={() => picker.current?.click()}
            className="w-full rounded-xl bg-blue-700 py-5 text-lg font-semibold text-white"
          >
            📷 {shots.length ? "עוד תמונות" : "צלם"}
          </button>

          {shots.length > 0 && (
            <>
              <p role="status" className="text-sm text-zinc-600">
                {uploading ? `מעלה… ${done}/${shots.length}` : `${done} תמונות נשמרו`}
              </p>
              <div className="grid grid-cols-3 gap-2">
                {shots.map((s) => (
                  <div key={s.key} className="relative aspect-square overflow-hidden rounded-lg bg-zinc-100">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.preview} alt="" className="h-full w-full object-cover" />
                    {s.state === "uploading" && <div className="absolute inset-0 bg-white/60" />}
                    {s.state === "done" && (
                      <span className="absolute bottom-1 left-1 rounded-full bg-emerald-600 px-1.5 text-xs text-white">✓</span>
                    )}
                    {s.state === "failed" && (
                      <button
                        type="button"
                        onClick={() => void uploadOne(s)}
                        title={s.error}
                        className="absolute inset-0 flex items-center justify-center bg-red-600/70 text-sm font-medium text-white"
                      >
                        נסה שוב
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {failed.length > 0 && <p role="alert" className="text-sm text-red-600">{failed[0].error}</p>}
            </>
          )}

          <button
            type="button"
            onClick={() => void finish()}
            disabled={busy || uploading > 0 || done === 0}
            className="mt-auto w-full rounded-xl border border-zinc-300 py-4 text-lg font-medium text-zinc-800 disabled:opacity-40"
          >
            סיום
          </button>
        </>
      )}

      {finished && (
        <div className="space-y-5 text-center">
          <div className="text-5xl">✅</div>
          <p className="text-xl font-semibold text-zinc-900">התקבל — {done} תמונות</p>
          <p className="text-sm text-zinc-500">המשרד יראה את הרכב במערכת.</p>
          {shareUrl && plate && (
            <a
              href={`https://wa.me/?text=${encodeURIComponent(`תמונות רכב ${formatPlate(plate)}:\n${shareUrl}`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full rounded-xl border border-emerald-600 py-4 text-lg font-semibold text-emerald-700"
            >
              שליחה לשמאי בוואטסאפ
            </a>
          )}
          <button type="button" onClick={nextCar} className="w-full rounded-xl bg-blue-700 py-4 text-lg font-semibold text-white">
            רכב נוסף
          </button>
        </div>
      )}

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </main>
  );
}
