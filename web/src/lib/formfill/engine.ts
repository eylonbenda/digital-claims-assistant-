import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LABELS } from "./labels";
import { normalizeClaimDates } from "./dates";
import { foldOverflowThirdParties, thirdPartySlots } from "./overflow";
import type { ClaimData } from "./types";
import { visualRuns } from "./bidi";

const FILL = rgb(0.05, 0.13, 0.55);
const MARK = rgb(0.75, 0.05, 0.05);

// Blank template PDFs + the Hebrew font live next to this module.
// NOTE: app-hebrew.ttf is Noto Sans Hebrew (OFL 1.1 — license bundled as OFL.txt).
// Path is process.cwd()-relative and bundled via next.config `outputFileTracingIncludes`.
export const ASSETS = path.join(process.cwd(), "src", "lib", "formfill", "assets");

export type TextField = {
  key: string;
  page?: number;
  right: number;
  y: number;
  size?: number;
  // Multi-line support for long free text (e.g. accident.description) drawn over a form's
  // ruled lines: `width` = max line width in pt; overflowing text word-wraps onto extra
  // lines, each `lineHeight` pt below the previous (default size+3), up to `maxLines`
  // (default 1 → no wrap). If it still doesn't fit, the font size is stepped down until
  // it does (min 5pt), then the last line is clipped.
  width?: number;
  lineHeight?: number;
  maxLines?: number;
  // For forms that split a single canonical name string (e.g. ThirdParty.driver_name /
  // owner_name — there's no first/last split for third parties in ClaimData) across two
  // separate שם פרטי / שם משפחה columns: "first" draws the first whitespace-delimited token,
  // "rest" draws everything after it. A single-token name renders entirely under "first";
  // "rest" then has nothing to draw and is skipped. Two Field entries with the same `key` and
  // different `part` map the one string onto both columns.
  part?: "first" | "rest";
};
export type CheckboxField = {
  key: string;
  type: "checkbox";
  page?: number;
  size?: number;
  options: Record<string, [number, number]>;
  // For a single box that means "this text field is filled" (e.g. מגדל's "אני ממנה את
  // השמאי ___" box ↔ assessor_name): any non-empty value ticks options.yes.
  ifSet?: boolean;
};
export type Field = TextField | CheckboxField;
export type Template = { insurer: string; srcFile: string; fields: Field[] };

const get = (obj: unknown, p: string): unknown =>
  p.split(".").reduce<unknown>(
    (o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]),
    obj
  );

// Synthetic ".full_name" key for forms with a single merged name cell: joins the
// parent object's first_name + last_name (e.g. "insured.full_name", "driver.full_name").
const resolve = (obj: unknown, p: string): unknown => {
  if (p.endsWith(".full_name")) {
    const parent = get(obj, p.slice(0, -".full_name".length));
    if (parent && typeof parent === "object") {
      const { first_name, last_name } = parent as { first_name?: string; last_name?: string };
      return [first_name, last_name].filter(Boolean).join(" ") || undefined;
    }
    return undefined;
  }
  return get(obj, p);
};

const isCheckbox = (f: Field): f is CheckboxField => "type" in f && f.type === "checkbox";

type Page = ReturnType<PDFDocument["getPages"]>[number];
type Font = Awaited<ReturnType<PDFDocument["embedFont"]>>;

// Right-anchored at `right`. Mixed RTL/LTR text is drawn run by run (see bidi.ts).
export function drawRightAnchored(page: Page, text: string, right: number, y: number, size: number, font: Font) {
  const runs = visualRuns(text);
  const widths = runs.map((r) => font.widthOfTextAtSize(r.text, size));
  let x = right - widths.reduce((a, b) => a + b, 0);
  runs.forEach((r, i) => {
    page.drawText(r.text, { x, y, size, font, color: FILL });
    x += widths[i];
  });
}

export async function fillForm(
  template: Template,
  rawData: unknown,
  fontFile = "app-hebrew.ttf"
): Promise<Uint8Array> {
  // ISO dates in, dd/mm/yyyy on the form. Done here so every caller is covered.
  // Third parties beyond the rows this form has go into the accident description.
  const data = foldOverflowThirdParties(
    normalizeClaimDates(rawData) as ClaimData,
    thirdPartySlots(template.fields.map((f) => f.key)),
  );
  const pdf = await PDFDocument.load(readFileSync(path.join(ASSETS, template.srcFile)));
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(readFileSync(path.join(ASSETS, fontFile)), {
    subset: false,
  });
  const pages = pdf.getPages();

  for (const f of template.fields) {
    const page = pages[f.page ?? 0];
    if (isCheckbox(f)) {
      const val = get(data, f.key);
      // Booleans match the "yes"/"no" option keys — for on-form כן/לא boxes driven by
      // boolean canonical fields (police.notified, garage.is_arrangement, …).
      const optKey = f.ifSet
        ? val != null && String(val).trim() !== "" ? "yes" : undefined
        : typeof val === "boolean" ? (val ? "yes" : "no") : typeof val === "string" ? val : undefined;
      const pos = optKey !== undefined ? f.options[optKey] : undefined;
      if (pos) page.drawText("X", { x: pos[0], y: pos[1], size: f.size ?? 11, font, color: MARK });
      continue;
    }
    const raw = resolve(data, f.key);
    if (raw == null || raw === "") continue;
    // Enum fields rendered as free text get their Hebrew label (vehicle.type "private" -> "פרטי").
    // Checkbox forms are unaffected — they map the enum key to a box above.
    // Array indices are normalized out for the vocabulary lookup, so
    // third_parties.0.vehicle_type resolves LABELS["third_parties.vehicle_type"].
    const labelKey = f.key.replace(/\.\d+(?=\.)/g, "");
    let s = (LABELS[f.key] ?? LABELS[labelKey])?.[String(raw)] ?? String(raw);
    if (f.part) {
      const tokens = s.trim().split(/\s+/);
      s = f.part === "first" ? (tokens[0] ?? "") : tokens.slice(1).join(" ");
      if (!s) continue;
    }
    let size = f.size ?? 10;
    const maxLines = f.maxLines ?? 1;

    if (f.width && maxLines > 1) {
      // Word-wrap into up to maxLines lines of at most f.width pt, shrinking the font
      // until it fits. Splitting on spaces keeps logical order; each line is drawn
      // right-anchored, so Hebrew reads correctly line by line.
      const wrap = (sz: number): string[] => {
        const lines: string[] = [];
        let line = "";
        for (const word of s.split(/\s+/)) {
          const cand = line ? line + " " + word : word;
          if (line && font.widthOfTextAtSize(cand, sz) > f.width!) {
            lines.push(line);
            line = word;
          } else {
            line = cand;
          }
        }
        if (line) lines.push(line);
        return lines;
      };
      let lines = wrap(size);
      while (lines.length > maxLines && size > 5) {
        size -= 0.5;
        lines = wrap(size);
      }
      lines.slice(0, maxLines).forEach((line, i) => {
        drawRightAnchored(page, line, f.right, f.y - i * (f.lineHeight ?? size + 3), size, font);
      });
      continue;
    }

    // Hebrew drawn in logical order — pdf-lib + fontkit shape RTL. Right-anchored.
    drawRightAnchored(page, s, f.right, f.y, size, font);
  }
  return pdf.save();
}
