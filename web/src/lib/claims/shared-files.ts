// One stored file can be filed under more than one document type: an appraiser
// report PDF that also holds the fee invoice gets a second row on the same
// storage_path. Of the rows sharing a path, the earliest is the file's original
// filing; the others are filings of a part of it. Pure.
// Spec: docs/superpowers/specs/2026-11-28-fee-invoice-inside-report-design.md

export type FileRow = { id: string; type: string; storage_path: string; uploaded_at: string };

// By time (Postgres and JS print it differently, so parse), then id for a stable tie-break.
const earlier = (a: FileRow, b: FileRow) => {
  const ta = Date.parse(a.uploaded_at);
  const tb = Date.parse(b.uploaded_at);
  return ta < tb || (ta === tb && a.id < b.id);
};

function originalOf(path: string, rows: FileRow[]): FileRow | null {
  let first: FileRow | null = null;
  for (const r of rows) if (r.storage_path === path && (!first || earlier(r, first))) first = r;
  return first;
}

export const isOriginal = (row: FileRow, rows: FileRow[]): boolean =>
  originalOf(row.storage_path, rows)?.id === row.id;

/**
 * What deleting `target` removes. Deleting the original removes the file, so every
 * filing on it goes too; deleting another filing leaves the file and the original.
 */
export function deletionPlan(target: FileRow, rows: FileRow[]): { rowIds: string[]; removeObject: boolean } {
  const onPath = rows.filter((r) => r.storage_path === target.storage_path);
  if (!isOriginal(target, onPath)) return { rowIds: [target.id], removeObject: false };
  return { rowIds: [target.id, ...onPath.filter((r) => r.id !== target.id).map((r) => r.id)], removeObject: true };
}

/** Each row that files a part of another filing's file → that original's type. */
export function bundledIn(rows: FileRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    const original = originalOf(r.storage_path, rows);
    if (original && original.id !== r.id) out.set(r.id, original.type);
  }
  return out;
}
