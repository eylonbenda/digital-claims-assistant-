import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACTIVE_DOCS_ALLOW, activeDocuments } from "./active-documents";

const SRC = path.resolve(__dirname, "../..");
const NEEDLE = 'from("claim_documents")';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}
const rel = (p: string) => path.relative(SRC, p).split(path.sep).join("/");

// The statement around index i: from the previous ; { or } to the next ;.
function statementAt(text: string, i: number): string {
  let start = i;
  while (start > 0 && !";{}".includes(text[start - 1])) start--;
  const end = text.indexOf(";", i);
  return text.slice(start, end === -1 ? text.length : end);
}

describe("activeDocuments", () => {
  it("adds the superseded_at filter", () => {
    const calls: unknown[][] = [];
    const q = { is(column: string, value: null) { calls.push([column, value]); return q; } };
    expect(activeDocuments(q)).toBe(q);
    expect(calls).toEqual([["superseded_at", null]]);
  });

  it("every claim_documents read in src goes through activeDocuments", () => {
    const allowed = new Set(ACTIVE_DOCS_ALLOW.map((a) => a.file));
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      if (allowed.has(rel(file))) continue;
      const text = fs.readFileSync(file, "utf8");
      for (let i = text.indexOf(NEEDLE); i !== -1; i = text.indexOf(NEEDLE, i + 1)) {
        const stmt = statementAt(text, i);
        if (/\.(insert|update|delete)\(/.test(stmt) || /\b(active|superseded)Documents\(/.test(stmt)) continue;
        offenders.push(`${rel(file)}:${text.slice(0, i).split("\n").length}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the allow-list names only files that still read claim_documents", () => {
    for (const a of ACTIVE_DOCS_ALLOW) {
      const p = path.join(SRC, a.file);
      expect(fs.existsSync(p), a.file).toBe(true);
      expect(fs.readFileSync(p, "utf8").includes(NEEDLE), a.file).toBe(true);
      expect(a.reason.length).toBeGreaterThan(0);
    }
  });
});
