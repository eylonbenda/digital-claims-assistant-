import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACTIVE_DOCS_ALLOW, activeDocuments } from "./active-documents";

const SRC = path.resolve(__dirname, "../..");
// Any quote style, any spacing.
const CALL = /\.from\(\s*['"`]claim_documents['"`]\s*\)/g;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}
const rel = (p: string) => path.relative(SRC, p).split(path.sep).join("/");

/**
 * Lines of each claim_documents call that is neither a write nor wrapped in
 * activeDocuments()/supersededDocuments(). Judged per call, not per statement, so a
 * second unwrapped read inside the same Promise.all is still caught. A table name
 * held in a variable is not seen — none exists today.
 */
function unwrappedReads(text: string): number[] {
  const lines: number[] = [];
  for (const m of text.matchAll(CALL)) {
    const at = m.index ?? 0;
    const after = text.slice(at + m[0].length);
    if (/^\s*\.(insert|update|delete|upsert)\(/.test(after)) continue;
    // Back over the receiver (svc, supabase, client) to what wraps it.
    const before = text.slice(0, at).replace(/\s*[\w$.]*\s*$/, "");
    if (/\b(active|superseded)Documents\(\s*$/.test(before)) continue;
    lines.push(text.slice(0, at).split("\n").length);
  }
  return lines;
}

describe("activeDocuments", () => {
  it("adds the superseded_at filter", () => {
    const calls: unknown[][] = [];
    const q = { is(column: string, value: null) { calls.push([column, value]); return q; } };
    expect(activeDocuments(q)).toBe(q);
    expect(calls).toEqual([["superseded_at", null]]);
  });

  it("the scanner judges each call, not the statement", () => {
    expect(unwrappedReads('const a = await activeDocuments(svc.from("claim_documents").select("id")).eq("x", 1);')).toEqual([]);
    expect(unwrappedReads('await svc.from("claim_documents").update({ a: 1 }).eq("id", x);')).toEqual([]);
    expect(unwrappedReads('await supersededDocuments(supabase\n  .from("claim_documents")\n  .select("id"));')).toEqual([]);
    // A second, unwrapped read beside a wrapped one in the same Promise.all.
    expect(
      unwrappedReads('await Promise.all([activeDocuments(svc.from("claim_documents").select("a")),\n svc.from("claim_documents").select("b")]);'),
    ).toEqual([2]);
    expect(unwrappedReads("await svc.from('claim_documents').select('id');")).toEqual([1]);
    expect(unwrappedReads('await svc.from( `claim_documents` ).select("id");')).toEqual([1]);
  });

  it("every claim_documents read in src goes through activeDocuments", () => {
    const allowed = new Map(ACTIVE_DOCS_ALLOW.map((a) => [a.file, a.reads]));
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const reads = unwrappedReads(fs.readFileSync(file, "utf8"));
      const allowedReads = allowed.get(rel(file)) ?? 0;
      // An allow-listed file keeps exactly its known unfiltered reads — a new one fails.
      if (reads.length !== allowedReads) {
        offenders.push(`${rel(file)}: ${reads.length} unwrapped (allowed ${allowedReads}) at ${reads.join(",")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the allow-list names only files that still read claim_documents", () => {
    for (const a of ACTIVE_DOCS_ALLOW) {
      const p = path.join(SRC, a.file);
      expect(fs.existsSync(p), a.file).toBe(true);
      expect(unwrappedReads(fs.readFileSync(p, "utf8")).length, a.file).toBeGreaterThan(0);
      expect(a.reason.length).toBeGreaterThan(0);
    }
  });
});
