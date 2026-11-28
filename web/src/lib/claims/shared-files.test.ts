import { describe, expect, test } from "vitest";
import { bundledIn, deletionPlan, isOriginal } from "./shared-files";

const row = (id: string, type: string, storage_path: string, uploaded_at: string) => ({
  id, type, storage_path, uploaded_at,
});
const report = row("r", "appraiser_report", "c/report.pdf", "2026-11-28T10:00:00Z");
const fee = row("f", "assessor_fee_invoice", "c/report.pdf", "2026-11-28T10:00:05Z");
const photo = row("p", "car_photo", "c/photo.jpg", "2026-11-28T09:00:00Z");

describe("isOriginal", () => {
  test("the earliest row on a path is its original; a lone row is its own", () => {
    expect(isOriginal(report, [report, fee, photo])).toBe(true);
    expect(isOriginal(fee, [report, fee, photo])).toBe(false);
    expect(isOriginal(photo, [report, fee, photo])).toBe(true);
  });

  test("same timestamp → the smaller id is the original", () => {
    const a = row("a", "x", "p", "2026-11-28T10:00:00Z");
    const b = row("b", "y", "p", "2026-11-28T10:00:00Z");
    expect([isOriginal(a, [b, a]), isOriginal(b, [b, a])]).toEqual([true, false]);
  });
});

describe("deletionPlan", () => {
  test("a lone file: its row and the object", () => {
    expect(deletionPlan(photo, [photo])).toEqual({ rowIds: ["p"], removeObject: true });
  });

  test("the original: every row on the path and the object", () => {
    expect(deletionPlan(report, [report, fee])).toEqual({ rowIds: ["r", "f"], removeObject: true });
  });

  test("a filing of a part: only that row; the file stays", () => {
    expect(deletionPlan(fee, [report, fee])).toEqual({ rowIds: ["f"], removeObject: false });
  });

  test("rows on other paths are never touched", () => {
    expect(deletionPlan(report, [report, fee, photo]).rowIds).toEqual(["r", "f"]);
  });
});

describe("bundledIn", () => {
  test("maps each non-original row to the type of the file's original", () => {
    expect(bundledIn([fee, photo, report])).toEqual(new Map([["f", "appraiser_report"]]));
    expect(bundledIn([photo])).toEqual(new Map());
  });
});
