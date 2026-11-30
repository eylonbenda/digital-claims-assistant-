// A document replaced by a newer one of the same single-file type stays in the
// table (superseded_at set, migration 019) so it can be restored, but it is never
// shown, counted or sent. Every read of claim_documents goes through one of these;
// active-documents.test.ts fails on a read that doesn't.
// Spec: docs/superpowers/specs/2026-11-30-compose-upload-replace-design.md

/** Only documents in force (not replaced). */
export function activeDocuments<Q extends { is(column: string, value: null): Q }>(q: Q): Q {
  return q.is("superseded_at", null);
}

/** Only replaced documents — the files tab's "הוחלפו" section. */
export function supersededDocuments<Q extends { not(column: string, operator: string, value: null): Q }>(q: Q): Q {
  return q.not("superseded_at", "is", null);
}

/**
 * Files whose claim_documents reads legitimately see every row, replaced ones
 * included — with the exact number of such reads, so a new one still fails the guard.
 */
export const ACTIVE_DOCS_ALLOW: { file: string; reads: number; reason: string }[] = [
  {
    file: "app/api/claims/[id]/documents/[docId]/route.ts",
    reads: 2,
    reason: "PATCH loads its target whatever its state; DELETE needs every row on the path for deletionPlan",
  },
  { file: "app/api/claims/[id]/route.ts", reads: 1, reason: "deleting a claim removes every stored object, replaced ones too" },
  {
    file: "app/api/claims/[id]/documents/[docId]/restore/route.ts",
    reads: 1,
    reason: "restores a replaced row, read by id whatever its state",
  },
];
