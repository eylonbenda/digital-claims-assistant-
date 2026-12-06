"use client";

import { useRef, useState } from "react";

type Status = { kind: "idle" } | { kind: "busy" } | { kind: "done"; name: string } | { kind: "error"; message: string };

const FAILED = "ההעלאה נכשלה. בדקו את החיבור ונסו שוב.";

export default function ReportUpload({ token }: { token: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function upload(file: File) {
    setStatus({ kind: "busy" });
    const body = new FormData();
    body.set("file", file);
    const res = await fetch(`/api/shares/${token}/report`, { method: "POST", body }).catch(() => null);
    if (input.current) input.current.value = "";
    if (res?.ok) {
      setStatus({ kind: "done", name: file.name });
      return;
    }
    const json = res ? await res.json().catch(() => ({})) : {};
    setStatus({ kind: "error", message: typeof json.error === "string" ? json.error : FAILED });
  }

  return (
    <div className="space-y-3">
      <input
        ref={input}
        type="file"
        accept="application/pdf,image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={status.kind === "busy"}
        className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
      >
        {status.kind === "busy" ? "מעלה…" : status.kind === "done" ? "העלאת קובץ נוסף" : "בחירת קובץ"}
      </button>
      {status.kind === "done" && (
        <p role="status" className="text-sm text-emerald-700">
          הדוח התקבל ✓ <span className="text-zinc-500">({status.name})</span>
        </p>
      )}
      {status.kind === "error" && (
        <p role="alert" className="text-sm text-red-600">{status.message}</p>
      )}
    </div>
  );
}
