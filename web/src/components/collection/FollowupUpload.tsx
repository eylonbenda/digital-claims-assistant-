"use client";

import { useState } from "react";
import { sentTitle } from "@/lib/collection/recipient";
import { compressImage } from "@/lib/images/compress";
import { followupLabel, type FollowupField } from "@/lib/collection/followup-fields";

type DocType = string;
type LocalDoc = {
  localId: string;
  type: DocType;
  name: string;
  status: "uploading" | "done" | "error";
  error?: string;
};

// Post-submit document upload: the client can add documents they didn't include the
// first time (the agent often asks for more). Reuses POST /api/claims/documents.
export default function FollowupUpload({
  token,
  existingCounts,
  handlerName,
  fields,
  consentFormUrl,
}: {
  token: string;
  existingCounts: Record<string, number>;
  // Name of the business handling the claim (agent or garage), when stored.
  handlerName?: string | null;
  // From followupFields on the server: the still-missing documents a chase message
  // can ask for, so every requested item has somewhere to go.
  fields: FollowupField[];
  // The pre-filled consent form to sign, when this claim's insurer has one mapped.
  consentFormUrl?: string | null;
}) {
  const [docs, setDocs] = useState<LocalDoc[]>([]);

  async function uploadDoc(type: DocType, file: File) {
    const localId = crypto.randomUUID();
    setDocs((p) => [...p, { localId, type, name: file.name, status: "uploading" }]);
    try {
      const compressed = await compressImage(file);
      const fd = new FormData();
      fd.append("token", token);
      fd.append("type", type);
      fd.append("file", compressed);
      const res = await fetch("/api/claims/documents", { method: "POST", body: fd });
      const err = res.ok
        ? undefined
        : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? "ההעלאה נכשלה");
      setDocs((p) =>
        p.map((d) =>
          d.localId === localId ? { ...d, status: res.ok ? "done" : "error", error: err } : d
        )
      );
    } catch {
      setDocs((p) =>
        p.map((d) => (d.localId === localId ? { ...d, status: "error" } : d))
      );
    }
  }

  const existingTotal = Object.values(existingCounts).reduce((a, b) => a + b, 0);

  return (
    <div className="mx-auto max-w-md p-6">
      <div className="text-center">
        <div className="text-5xl">✅</div>
        <h1 className="mt-4 text-2xl font-bold text-zinc-900">{sentTitle(handlerName)}</h1>
        <p className="mt-2 text-zinc-500">
          תודה! צריך להוסיף מסמך או תמונה שלא צירפת? אפשר להעלות גם עכשיו —
          זה יתווסף לתיק שלך.
        </p>
      </div>

      {existingTotal > 0 && (
        <p className="mt-4 rounded-lg bg-zinc-50 px-3 py-2 text-center text-xs text-zinc-500">
          כבר בתיק:{" "}
          {Object.entries(existingCounts)
            .filter(([, n]) => n > 0)
            .map(([t, n]) => `${followupLabel(t)} (${n})`)
            .join(" · ")}
        </p>
      )}

      <div className="mt-5 space-y-3">
        {fields.map((f) => (
          <DocField
            key={f.type}
            label={f.label}
            hint={f.hint}
            download={f.type === "info_consent" && consentFormUrl ? { url: consentFormUrl, label: "הורדת הטופס הממולא לחתימה" } : undefined}
            type={f.type}
            multiple={f.multiple}
            docs={docs}
            onPick={(type, files) => Array.from(files).forEach((file) => uploadDoc(type, file))}
          />
        ))}
      </div>
    </div>
  );
}

function DocField({
  label,
  hint,
  type,
  multiple,
  docs,
  onPick,
  download,
}: {
  label: string;
  hint?: string;
  download?: { url: string; label: string };
  type: DocType;
  multiple?: boolean;
  docs: LocalDoc[];
  onPick: (type: DocType, files: FileList) => void;
}) {
  const mine = docs.filter((d) => d.type === type);
  return (
    <div className="rounded-xl border border-zinc-200 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <label className="shrink-0 cursor-pointer rounded-lg border border-blue-600 px-3 py-1.5 text-sm text-blue-700">
          {mine.length ? "הוסף/י" : "צילום / קובץ"}
          <input
            type="file"
            // No `capture` attribute: it forces the camera on iOS/Android and hides the
            // gallery + Files options. Without it the OS offers camera, gallery and file
            // browser — which is what "צילום / קובץ" promises. PDFs are accepted too
            // (the server sniffs magic bytes and already allows them).
            accept="image/*,application/pdf"
            multiple={multiple}
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) onPick(type, e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {hint && <p className="mt-1 text-xs text-zinc-500">{hint}</p>}
      {download && (
        <a
          href={download.url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-block text-sm font-medium text-blue-700 underline"
        >
          {download.label}
        </a>
      )}
      {mine.length > 0 && (
        <ul className="mt-2 space-y-1">
          {mine.map((d) => (
            <li key={d.localId} className="text-sm">
              <div className="flex items-center gap-2">
                <span className="truncate">
                  {d.status === "uploading" ? "⏳" : d.status === "done" ? "✅" : "⚠️"} {d.name}
                </span>
              </div>
              {d.status === "error" && d.error && (
                <p className="mt-0.5 text-xs text-red-600">{d.error}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
