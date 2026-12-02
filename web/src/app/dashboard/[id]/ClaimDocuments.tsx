"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DOC_OPTIONS } from "./AgentDocUpload";
import { RESTORE, RESTORE_FAILED, replacedSection } from "./replaced-copy";
import ReplacedNote from "./ReplacedNote";

export type DocView = {
  id: string;
  type: string;
  mime: string | null;
  uploaded_at: string;
  url: string | null; // short-lived signed URL, or null if signing failed
  // One file filed under several types (lib/claims/shared-files.ts): on a filing of
  // a part, the type of the file's original; on the original, the other filings.
  bundledIn?: string | null;
  alsoFiledAs?: string[];
};

// Hebrew labels + display order for all document types (claimant + agent uploads).
const DOC_META: { type: string; label: string; icon: string }[] = [
  { type: "drivers_license",          label: "רישיון נהיגה",                    icon: "🪪" },
  { type: "vehicle_reg",              label: "רישיון רכב",                      icon: "📄" },
  { type: "id_card",                  label: "תעודת זהות",                      icon: "🪪" },
  { type: "car_photo",                label: "תמונות הרכב / התאונה",             icon: "📷" },
  { type: "third_party_doc",          label: "מסמכי צד ג'",                     icon: "🚗" },
  { type: "police_report",            label: "אישור משטרה",                      icon: "👮" },
  { type: "appraiser_report",         label: "דוח שמאי",                        icon: "📋" },
  { type: "assessor_fee_invoice",     label: 'חשבון שכ"ט שמאי',                icon: "🧾" },
  { type: "assessor_fee_receipt",     label: 'קבלה שכ"ט שמאי',                 icon: "💳" },
  { type: "garage_invoice",           label: "חשבונית תיקון",                   icon: "🧾" },
  { type: "repair_receipt",           label: "קבלה על תשלום",                   icon: "💳" },
  { type: "demand_form",              label: "מכתב דרישה",                      icon: "📝" },
  { type: "no_claim_confirmation",    label: "אישור אי-הגשת תביעה",             icon: "✉️" },
  { type: "loss_confirmation",        label: "אישור הפסדים",                    icon: "✉️" },
  { type: "bank_details",             label: "פרטי חשבון בנק",                  icon: "🏦" },
  { type: "insurance_history",        label: "עבר ביטוחי",                      icon: "📂" },
  { type: "lien_release",             label: "אישור הסרת שיעבוד",               icon: "🔓" },
  { type: "info_consent",             label: "הסכמה למשרד הרישוי",              icon: "📝" },
  { type: "power_of_attorney",        label: "ייפוי כוח",                       icon: "📜" },
  { type: "vat_offset_confirmation",  label: 'אישור רו"ח — קיזוז מע"מ',        icon: "📊" },
  { type: "keys",                     label: "מפתחות",                          icon: "🔑" },
  { type: "other",                    label: "אחר",                             icon: "📎" },
];

const FALLBACK_META = { label: "מסמך", icon: "📎" };
const labelOf = (type: string) => DOC_META.find((m) => m.type === type)?.label ?? type;

function isImage(mime: string | null) {
  return !!mime && mime.startsWith("image/");
}

// A file a newer upload of the same type replaced (migration 019): kept, restorable.
export type ReplacedDocView = { id: string; type: string; uploaded_at: string; url: string | null };

export default function ClaimDocuments({
  claimId,
  docs,
  replaced = [],
  closed = false,
}: {
  claimId: string;
  docs: DocView[];
  replaced?: ReplacedDocView[];
  closed?: boolean;
}) {
  const [zoom, setZoom] = useState<DocView | null>(null);

  if (docs.length === 0 && replaced.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500">
        הלקוח עדיין לא העלה מסמכים.
      </p>
    );
  }

  // Group by type, preserving DOC_META order; unknown types fall to the end.
  const groups = new Map<string, DocView[]>();
  for (const d of docs) {
    if (!groups.has(d.type)) groups.set(d.type, []);
    groups.get(d.type)!.push(d);
  }
  const orderedTypes = [
    ...DOC_META.map((m) => m.type).filter((t) => groups.has(t)),
    ...[...groups.keys()].filter((t) => !DOC_META.some((m) => m.type === t)),
  ];

  return (
    <div className="space-y-6">
      {orderedTypes.map((type) => {
        const meta = DOC_META.find((m) => m.type === type) ?? {
          ...FALLBACK_META,
          type,
        };
        const items = groups.get(type)!;
        return (
          <div key={type}>
            <h3 className="mb-2 text-sm font-medium text-zinc-700">
              <span className="ml-1">{meta.icon}</span>
              {meta.label}
              <span className="mr-1 text-zinc-400"> ({items.length})</span>
            </h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {items.map((d) => (
                <div key={d.id} className="space-y-1">
                  <DocCard doc={d} onZoom={() => setZoom(d)} />
                  {d.bundledIn && <p className="text-xs text-zinc-500">בתוך: {labelOf(d.bundledIn)}</p>}
                  {!closed && <DocActions claimId={claimId} doc={d} />}
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {replaced.length > 0 && (
        <details className="rounded-xl border border-line p-3">
          <summary className="cursor-pointer text-sm font-medium text-zinc-700">{replacedSection(replaced.length)}</summary>
          <ul className="mt-2 space-y-2">
            {replaced.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 text-xs text-zinc-600">
                <span>{labelOf(r.type)}</span>
                <span>{new Date(r.uploaded_at).toLocaleDateString("he-IL")}</span>
                {r.url && (
                  <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                    צפה בקובץ ↗
                  </a>
                )}
                {!closed && <RestoreButton claimId={claimId} docId={r.id} />}
              </li>
            ))}
          </ul>
        </details>
      )}

      {zoom && (
        <button
          type="button"
          onClick={() => setZoom(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          aria-label="סגור"
        >
          {zoom.url && isImage(zoom.mime) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={zoom.url}
              alt="מסמך"
              className="max-h-full max-w-full rounded-lg object-contain"
            />
          ) : null}
        </button>
      )}
    </div>
  );
}

function RestoreButton({ claimId, docId }: { claimId: string; docId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function restore() {
    setBusy(true);
    setFailed(false);
    const res = await fetch(`/api/claims/${claimId}/documents/${docId}/restore`, { method: "POST" }).catch(() => null);
    setBusy(false);
    if (!res?.ok) setFailed(true);
    else router.refresh();
  }
  return (
    <span>
      <button type="button" onClick={restore} disabled={busy} className="font-medium text-brand hover:underline disabled:opacity-50">
        {RESTORE}
      </button>
      {failed && <span className="ms-2 text-red-600">{RESTORE_FAILED}</span>}
    </span>
  );
}

function DocCard({ doc, onZoom }: { doc: DocView; onZoom: () => void }) {
  const date = new Date(doc.uploaded_at).toLocaleDateString("he-IL");

  if (!doc.url) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-lg border border-red-200 bg-red-50 p-2 text-center text-xs text-red-500">
        קישור לא זמין
      </div>
    );
  }

  if (isImage(doc.mime)) {
    return (
      <button
        type="button"
        onClick={onZoom}
        className="group relative block aspect-square w-full overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100"
        title={`הועלה ${date}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={doc.url}
          alt="מסמך"
          loading="lazy"
          className="h-full w-full object-cover transition group-hover:scale-105"
        />
      </button>
    );
  }

  // PDFs / non-images → open in a new tab.
  return (
    <a
      href={doc.url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white p-2 text-center hover:bg-zinc-50"
      title={`הועלה ${date}`}
    >
      <span className="text-2xl">📄</span>
      <span className="text-xs text-blue-600">פתח PDF</span>
    </a>
  );
}

// Fix a mistaken upload: re-file it under the right type, or delete it.
function DocActions({ claimId, doc }: { claimId: string; doc: DocView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A retype into a single-file type that already had a file replaced it: say so, with undo.
  const [replaced, setReplaced] = useState<{ type: string; ids: { id: string }[] } | null>(null);
  const url = `/api/claims/${claimId}/documents/${doc.id}`;
  // A type outside the agent list (shouldn't happen) still shows as selected.
  const options = DOC_OPTIONS.some((o) => o.type === doc.type)
    ? DOC_OPTIONS
    : [{ type: doc.type, label: DOC_META.find((m) => m.type === doc.type)?.label ?? doc.type }, ...DOC_OPTIONS];

  async function call(init: RequestInit) {
    setBusy(true);
    setError(null);
    const res = await fetch(url, init);
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(json.error ?? "שגיאה");
      return;
    }
    setReplaced(json.replaced?.length && json.type ? { type: json.type, ids: json.replaced } : null);
    router.refresh();
  }

  function retype(type: string) {
    if (type === doc.type) return;
    call({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type }) });
  }

  function remove() {
    const prompt = doc.bundledIn
      ? `להסיר את הסימון "${labelOf(doc.type)}"? הקובץ נשאר בתיק תחת "${labelOf(doc.bundledIn)}".`
      : doc.alsoFiledAs?.length
        ? `למחוק את הקובץ מהתיק? הוא יימחק גם מ: ${doc.alsoFiledAs.map(labelOf).join(", ")}. אי אפשר לשחזר אותו.`
        : "למחוק את הקובץ מהתיק? אי אפשר לשחזר אותו.";
    if (!window.confirm(prompt)) return;
    call({ method: "DELETE" });
  }

  return (
    <div>
      <div className="flex items-center gap-1">
        <select
          value={doc.type}
          disabled={busy}
          onChange={(e) => retype(e.target.value)}
          aria-label="סוג המסמך"
          className="min-w-0 flex-1 rounded border border-zinc-200 bg-white px-1 py-0.5 text-xs text-zinc-600 disabled:opacity-50"
        >
          {options.map((o) => (
            <option key={o.type} value={o.type}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={remove}
          disabled={busy}
          title="מחק קובץ"
          aria-label="מחק קובץ"
          className="rounded px-1.5 py-0.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
        >
          מחק
        </button>
      </div>
      {error && <p className="mt-0.5 text-xs text-red-600">{error}</p>}
      {replaced && <ReplacedNote claimId={claimId} type={replaced.type} replaced={replaced.ids} />}
    </div>
  );
}
