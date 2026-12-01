// Which claim files the compose form offers, and how. Pure — spec:
// docs/superpowers/specs/2026-11-30-compose-upload-replace-design.md

export type ComposeDocument = { id: string; label: string; uploadedAt: string };

/**
 * The time the insurer last got the whole claim: the latest confirmed submission
 * (a submission sends every file), else the claim's submitted_at. An email from the
 * claim sends only the files picked, so it does not count.
 */
export function sendCutoff(confirmedAts: string[], submittedAt: string | null): string | null {
  let latest: string | null = null;
  for (const at of confirmedAts) if (!latest || Date.parse(at) > Date.parse(latest)) latest = at;
  return latest ?? submittedAt;
}

/** Files added after the cutoff (likely not with the insurer yet), and the rest. */
export function splitBySend(
  docs: ComposeDocument[],
  cutoff: string | null,
): { since: ComposeDocument[]; sent: ComposeDocument[] } {
  if (!cutoff) return { since: docs, sent: [] };
  const at = Date.parse(cutoff);
  return {
    since: docs.filter((d) => Date.parse(d.uploadedAt) > at),
    sent: docs.filter((d) => Date.parse(d.uploadedAt) <= at),
  };
}

/**
 * The form's list after a refresh: files uploaded from the form first, then the
 * server's. A local file stays while the server lists it as active or doesn't know
 * it yet (the refresh hasn't landed); it goes once the server knows it but not as
 * active (a newer upload replaced it).
 */
export function mergeUploaded(
  server: ComposeDocument[],
  local: ComposeDocument[],
  serverActiveIds: Set<string>,
  serverKnownIds: Set<string>,
): ComposeDocument[] {
  const keep = local.filter((d) => serverActiveIds.has(d.id) || !serverKnownIds.has(d.id));
  const ids = new Set(keep.map((d) => d.id));
  return [...keep, ...server.filter((d) => !ids.has(d.id))];
}
