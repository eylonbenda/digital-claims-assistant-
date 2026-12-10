"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ClaimData } from "@/lib/formfill/types";
import { MAX_THIRD_PARTIES } from "@/lib/collection/claim-state";
import { setPath } from "@/lib/formfill/set-path";
import { validatePhone } from "@/lib/validation/phone";
import type { Damages } from "@/lib/demand/damages";
import { DAMAGES_COPY } from "@/lib/cockpit/copy";
import DamagesFields from "./DamagesFields";

// ── immutable nested get/set by dot-path (supports numeric keys → arrays) ────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getPath(obj: any, path: string): string {
  const v = path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
  return v == null ? "" : String(v);
}

type Validator = (v: string) => string | null; // returns Hebrew error, or null if ok
type FieldDef = {
  path: string;
  label: string;
  type?: string;
  validate?: Validator;
  // Renders a <select>; "" is the "not set" option (removes the key).
  options?: { value: string; label: string }[];
  // Select values "true"/"false" are written as booleans.
  bool?: boolean;
};
// tpIndex: a third-party vehicle section (third_parties[tpIndex]) — one per vehicle.
type Section = { title: string; fields: FieldDef[]; tpOnly?: boolean; tpIndex?: number };

// ── field validators — catch the errors that get a filled form rejected ──────────
// Israeli ID: 9 digits, Luhn-style weighted checksum (ת"ז).
function validateIdNumber(v: string): string | null {
  const d = v.replace(/\D/g, "");
  if (d.length === 0) return null; // empty is "missing", not "invalid"
  if (d.length !== 9) return 'ת"ז חייבת 9 ספרות';
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let n = Number(d[i]) * ((i % 2) + 1);
    if (n > 9) n -= 9;
    sum += n;
  }
  return sum % 10 === 0 ? null : 'ת"ז לא תקינה (ספרת ביקורת)';
}
// Israeli plate: 7 or 8 digits.
function validatePlate(v: string): string | null {
  const d = v.replace(/\D/g, "");
  if (d.length === 0) return null;
  return d.length === 7 || d.length === 8 ? null : "מספר רישוי: 7–8 ספרות";
}
// Dates on an accident notice can't be in the future.
function validatePastDate(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "תאריך לא תקין";
  // Compare date-only (local) to avoid TZ edge cases at midnight.
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  return d.getTime() > today.getTime() ? "התאריך בעתיד" : null;
}

// Core accident-notice fields (canonical ClaimData; mirrors form-field-map §2).
const SECTIONS: Section[] = [
  {
    title: "מבוטח",
    fields: [
      { path: "insured.first_name", label: "שם פרטי" },
      { path: "insured.last_name", label: "שם משפחה" },
      { path: "insured.id_number", label: "תעודת זהות", validate: validateIdNumber },
      { path: "insured.birth_date", label: "תאריך לידה", type: "date", validate: validatePastDate },
      { path: "insured.mobile", label: "נייד", type: "tel", validate: validatePhone },
      { path: "insured.email", label: 'דוא"ל', type: "email" },
      { path: "insured.city", label: "עיר" },
      { path: "insured.street", label: "רחוב" },
      { path: "insured.house_no", label: "מספר בית" },
    ],
  },
  {
    title: "נהג בעת התאונה",
    fields: [
      { path: "driver.first_name", label: "שם פרטי" },
      { path: "driver.last_name", label: "שם משפחה" },
      { path: "driver.id_number", label: "תעודת זהות", validate: validateIdNumber },
      { path: "driver.license_number", label: "מספר רישיון" },
      { path: "driver.license_date", label: "תאריך הוצאת רישיון", type: "date", validate: validatePastDate },
      { path: "driver.license_type", label: "דרגת רישיון" },
      { path: "driver.relation_to_insured", label: "קרבה למבוטח" },
    ],
  },
  {
    title: "רכב",
    fields: [
      { path: "vehicle.plate", label: "מספר רישוי", validate: validatePlate },
      { path: "vehicle.manufacturer", label: "יצרן" },
      { path: "vehicle.model", label: "דגם" },
      { path: "vehicle.model_code", label: "קוד דגם" },
      { path: "vehicle.year", label: "שנת ייצור" },
      { path: "vehicle.odometer", label: "מד ק״מ" },
    ],
  },
  {
    title: "תאונה",
    fields: [
      { path: "accident.date", label: "תאריך", type: "date", validate: validatePastDate },
      { path: "accident.time", label: "שעה", type: "time" },
      { path: "accident.location", label: "מיקום" },
      { path: "accident.description", label: "תיאור" },
      { path: "accident.passengers", label: "נוסעים" },
      {
        path: "accident.police.notified",
        label: "דווח למשטרה",
        bool: true,
        options: [
          { value: "", label: "לא ידוע" },
          { value: "true", label: "כן" },
          { value: "false", label: "לא" },
        ],
      },
    ],
  },
  {
    title: "פוליסה",
    fields: [
      { path: "policy_number", label: "מספר פוליסה" },
      {
        path: "insurance_type",
        label: "סוג ביטוח",
        options: [
          { value: "", label: "לא ידוע" },
          { value: "comprehensive", label: "מקיף" },
          { value: "mandatory", label: "חובה" },
          { value: "third_party", label: "צד ג'" },
        ],
      },
    ],
  },
  {
    title: "תביעה",
    fields: [
      { path: "assessor_name", label: "שמאי" },
      { path: "tp_claim_number", label: "מספר תביעה אצל המבטחת" },
    ],
  },
  {
    // The garage repairing the vehicle — printed on the forms that have a מוסך box.
    title: "מוסך",
    fields: [
      { path: "garage.name", label: "שם המוסך" },
      { path: "garage.phone", label: "טלפון המוסך", type: "tel", validate: validatePhone },
      { path: "garage.address", label: "כתובת המוסך" },
      {
        path: "garage.is_arrangement",
        label: "מוסך הסדר",
        bool: true,
        options: [
          { value: "", label: "לא ידוע" },
          { value: "true", label: "כן" },
          { value: "false", label: "לא" },
        ],
      },
    ],
  },
  {
    title: "נזקים",
    fields: [
      { path: "damage.insured_vehicle", label: "נזק לרכב המבוטח" },
      { path: "damage.third_party_vehicle", label: "נזק לרכב צד ג'" },
    ],
  },
];

// One section per third-party vehicle (multi-car accidents), always at least one.
function tpSection(i: number, count: number): Section {
  const p = `third_parties.${i}`;
  return {
    title: count > 1 ? `צד ג' ${i + 1}` : "צד ג'",
    tpOnly: true,
    tpIndex: i,
    fields: [
      { path: `${p}.owner_name`, label: "שם בעל הרכב" },
      { path: `${p}.driver_name`, label: "שם הנהג" },
      { path: `${p}.phone`, label: "טלפון", validate: validatePhone },
      { path: `${p}.vehicle_plate`, label: "מספר רישוי", validate: validatePlate },
      { path: `${p}.id_number`, label: "תעודת זהות", validate: validateIdNumber },
      { path: `${p}.insurer`, label: "חברת ביטוח" },
      { path: `${p}.policy_number`, label: "מספר פוליסה" },
      { path: `${p}.damage_description`, label: "תיאור הנזק" },
    ],
  };
}

export default function FormFieldEditor({
  claimId,
  initial,
  missing = [],
  edited = false,
  claimType,
  insurer,
}: {
  claimId: string;
  initial: ClaimData;
  missing?: string[];
  edited?: boolean;
  claimType?: string;
  // The claimant's insurer key — enables a one-click regenerate after save.
  insurer?: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ClaimData>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Insurers whose stored accident notice the save refilled (empty: none was in the case file).
  const [refreshed, setRefreshed] = useState<string[]>([]);
  const [damagesErrors, setDamagesErrors] = useState<string[]>([]);
  // Bumped on reset so DamagesFields re-seeds its raw input text.
  const [resetKey, setResetKey] = useState(0);
  const showDamages = claimType === "third_party_report";

  function updateDamages(fn: (d: Damages) => Damages) {
    setData((d) => {
      const next = fn(d.damages ?? {});
      const rest = { ...d };
      delete rest.damages;
      return Object.keys(next).length ? { ...rest, damages: next } : rest;
    });
    setSaved(false);
  }

  function update(path: string, value: string, bool?: boolean) {
    const v = bool && value !== "" ? value === "true" : value;
    setData((d) => setPath(d, path, v));
    setSaved(false);
  }

  const tpCount = Math.max(1, data.third_parties?.length ?? 0);
  const sections = [...SECTIONS, ...Array.from({ length: tpCount }, (_, i) => tpSection(i, tpCount))];

  function addTp() {
    // A claim with no TP yet still shows one (empty) section — keep it as slot 0.
    setData((d) => ({ ...d, third_parties: [...(d.third_parties?.length ? d.third_parties : [{}]), {}] }));
    setSaved(false);
  }
  function removeTp(i: number) {
    setData((d) => ({ ...d, third_parties: (d.third_parties ?? []).filter((_, j) => j !== i) }));
    setSaved(false);
  }

  // The third-party section is noise on an own-policy claim — collapse it by
  // default rather than hide, so it's still reachable if a TP is involved.
  const collapseTp = claimType === "own_policy";

  // Live validation across all fields (skips the TP section when collapsed).
  const fieldErrors: { label: string; error: string }[] = [];
  for (const section of sections) {
    if (section.tpOnly && collapseTp) continue;
    for (const f of section.fields) {
      if (!f.validate) continue;
      const err = f.validate(getPath(data, f.path));
      const label = section.tpIndex != null && tpCount > 1 ? `${section.title} — ${f.label}` : f.label;
      if (err) fieldErrors.push({ label, error: err });
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/claims/${claimId}/form-data`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ form_data: data }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(json.error ?? "שמירה נכשלה");
      return;
    }
    setSaved(true);
    setRefreshed(Array.isArray(json.refreshed_forms) ? json.refreshed_forms : []);
    router.refresh(); // picks up the refilled form(s) in the case file
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-300 bg-white py-3 text-sm text-zinc-600 hover:border-blue-400 hover:text-blue-600"
      >
        ✏️ {edited ? "ערוך שדות הטופס (נערך)" : "השלם / תקן שדות בטופס"}
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-zinc-800">עריכת שדות הטופס</span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-sm text-zinc-400 hover:text-zinc-600"
        >
          סגור
        </button>
      </div>

      {missing.length > 0 && (
        <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <span className="font-medium">ה-AI סימן כחסר/לא ברור:</span>{" "}
          {missing.join(" · ")}
        </div>
      )}

      <p className="text-xs text-zinc-500">
        שדות ריקים מסומנים בכתום — השלם אותם או תקן ערכים שגויים. השמירה אינה משנה את
        מה שהלקוח מסר במקור (נשמר לתיעוד), רק את הנתונים שממלאים את הטופס.
      </p>

      <div className="space-y-5">
        {sections.map((section) => {
          const grid = (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
              {section.fields.map((f) => {
                const value = getPath(data, f.path);
                const empty = value.trim() === "";
                const err = f.validate ? f.validate(value) : null;
                return (
                  <label key={f.path} className="block">
                    <span className="text-xs text-zinc-500">{f.label}</span>
                    {f.options ? (
                      <select
                        value={value}
                        onChange={(e) => update(f.path, e.target.value, f.bool)}
                        className={`mt-1 w-full rounded-lg border px-2 py-1.5 text-sm outline-none focus:border-blue-500 ${
                        err
                          ? "border-red-400 bg-red-50"
                          : empty
                            ? "border-amber-300 bg-amber-50"
                            : "border-zinc-300"
                      }`}
                      >
                        {f.options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type={f.type ?? "text"}
                        value={value}
                        onChange={(e) => update(f.path, e.target.value)}
                        aria-invalid={!!err}
                        className={`mt-1 w-full rounded-lg border px-2 py-1.5 text-sm outline-none focus:border-blue-500 ${
                        err
                          ? "border-red-400 bg-red-50"
                          : empty
                            ? "border-amber-300 bg-amber-50"
                            : "border-zinc-300"
                      }`}
                      />
                    )}
                    {err && <span className="mt-1 block text-xs text-red-600">{err}</span>}
                  </label>
                );
              })}
            </div>
          );

          // Own-policy: keep the TP section available but out of the way.
          if (section.tpOnly && collapseTp) {
            return (
              <details key={section.title} className="rounded-lg border border-zinc-200 p-3">
                <summary className="cursor-pointer text-sm font-semibold text-zinc-500">
                  {section.title}{" "}
                  <span className="font-normal text-zinc-400">(רלוונטי לתביעת צד ג׳)</span>
                </summary>
                <div className="mt-3">{grid}</div>
              </details>
            );
          }

          return (
            <fieldset key={section.title}>
              <legend className="mb-2 flex items-center gap-3 text-sm font-semibold text-zinc-700">
                {section.title}
                {section.tpIndex != null && tpCount > 1 && (
                  <button
                    type="button"
                    onClick={() => removeTp(section.tpIndex!)}
                    className="text-xs font-normal text-red-600 hover:underline"
                  >
                    הסר רכב
                  </button>
                )}
              </legend>
              {grid}
            </fieldset>
          );
        })}
        {showDamages && (
          <DamagesFields
            key={resetKey}
            damages={data.damages}
            onChange={updateDamages}
            onErrors={setDamagesErrors}
          />
        )}
        {!collapseTp && tpCount < MAX_THIRD_PARTIES && (
          <button
            type="button"
            onClick={addTp}
            className="w-full rounded-lg border border-dashed border-zinc-300 py-2 text-sm text-zinc-600 hover:border-blue-400 hover:text-blue-600"
          >
            + הוסף רכב מעורב נוסף
          </button>
        )}
      </div>

      {fieldErrors.length > 0 && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          <span className="font-medium">{fieldErrors.length} שדות עם שגיאה:</span>{" "}
          {fieldErrors.map((e) => e.label).join(" · ")} — ניתן לשמור בכל זאת, אך כדאי
          לתקן לפני מילוי הטופס.
        </div>
      )}

      {showDamages && damagesErrors.length > 0 && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          <span className="font-medium">{DAMAGES_COPY.errorsTitle}:</span> {damagesErrors.join(" · ")}
        </div>
      )}

      {error && <p className="text-xs text-red-600">{error}</p>}
      {saved && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-green-50 px-3 py-2 text-xs text-green-700">
          <span>
            נשמר ✓{refreshed.length > 0 && " · הטופס בתיק עודכן"}
          </span>
          {insurer && (
            <a
              href={`/api/claims/${claimId}/form/${insurer}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-blue-600 hover:underline"
            >
              מלא טופס מעודכן ↗
            </a>
          )}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={busy || (showDamages && damagesErrors.length > 0)}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "שומר…" : "שמור שדות"}
        </button>
        <button
          type="button"
          onClick={() => { setData(initial); setResetKey((k) => k + 1); setSaved(false); setError(null); }}
          disabled={busy}
          className="text-sm text-zinc-500 hover:underline disabled:opacity-50"
        >
          אפס לשדות המקוריים
        </button>
      </div>
    </div>
  );
}
