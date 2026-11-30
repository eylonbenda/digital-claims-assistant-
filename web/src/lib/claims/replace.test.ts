import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const reportError = vi.fn();
vi.mock("@/lib/observability/report", () => ({ reportError }));
const { restoreReplacedBy, supersedeOthers } = await import("./replace");

type Call = { table: string; op: string; args: unknown[]; filters: unknown[][] };

// Records every call; the update resolves to `updated` rows (or `updateError`).
function fakeSvc(opts: { updated?: { id: string; uploaded_at: string }[]; updateError?: unknown } = {}) {
  const calls: Call[] = [];
  const svc = {
    from(table: string) {
      const call: Call = { table, op: "", args: [], filters: [] };
      calls.push(call);
      const q: Record<string, unknown> = {};
      for (const op of ["update", "insert"]) q[op] = (...args: unknown[]) => ((call.op = op), (call.args = args), q);
      for (const f of ["eq", "is", "neq", "in", "select"]) q[f] = (...args: unknown[]) => (call.filters.push([f, ...args]), q);
      q.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(
          call.op === "update"
            ? { data: opts.updateError ? null : (opts.updated ?? []), error: opts.updateError ?? null }
            : { data: null, error: null },
        ).then(res);
      return q;
    },
    storage: { from: () => { throw new Error("storage must not be touched"); } },
  };
  return { svc: svc as unknown as SupabaseClient, calls };
}
const input = { claimId: "c1", type: "vehicle_reg", newId: "n1", where: "/test" };
const OLD = { id: "o1", uploaded_at: "2026-11-20T10:00:00Z" };

describe("supersedeOthers", () => {
  it("supersedes the other active rows of a single-file type", async () => {
    const { svc, calls } = fakeSvc({ updated: [OLD] });
    expect(await supersedeOthers(svc, input)).toEqual([OLD]);
    const upd = calls.find((c) => c.op === "update")!;
    expect(upd.table).toBe("claim_documents");
    expect(upd.args[0]).toMatchObject({ superseded_by: "n1" });
    expect(typeof (upd.args[0] as { superseded_at: unknown }).superseded_at).toBe("string");
    expect(upd.filters).toEqual(
      expect.arrayContaining([
        ["eq", "claim_id", "c1"], ["eq", "type", "vehicle_reg"], ["is", "superseded_at", null], ["neq", "id", "n1"],
      ]),
    );
    const ev = calls.find((c) => c.op === "insert")!;
    expect(ev.table).toBe("claim_events");
    expect(ev.args[0]).toEqual({
      claim_id: "c1", type: "document_replaced", payload_json: { type: "vehicle_reg", new_id: "n1", old_ids: ["o1"] },
    });
  });

  it("does nothing for a multi-file type", async () => {
    const { svc, calls } = fakeSvc({ updated: [OLD] });
    expect(await supersedeOthers(svc, { ...input, type: "car_photo" })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("nothing to replace → no event, []", async () => {
    const { svc, calls } = fakeSvc({ updated: [] });
    expect(await supersedeOthers(svc, input)).toEqual([]);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("an update error is reported and returns []", async () => {
    const { svc } = fakeSvc({ updateError: { message: "boom" } });
    expect(await supersedeOthers(svc, input)).toEqual([]);
    expect(reportError).toHaveBeenCalledWith("/test", { message: "boom" }, { claimId: "c1", step: "replace" });
  });

  it("rows of another type on the same storage_path are untouched", async () => {
    // The update is scoped by type; storage is never called (the fake throws if it is).
    const { svc, calls } = fakeSvc({ updated: [OLD] });
    await supersedeOthers(svc, input);
    expect(calls.filter((c) => c.op === "update")).toHaveLength(1);
    expect(calls[0].filters).toContainEqual(["eq", "type", "vehicle_reg"]);
  });
});

describe("restoreReplacedBy", () => {
  const args = { claimId: "c1", replacerIds: ["n1"], where: "/test" };

  it("brings back what the removed or retyped file had replaced", async () => {
    const { svc, calls } = fakeSvc({ updated: [OLD] });
    expect(await restoreReplacedBy(svc, args)).toEqual(["o1"]);
    const upd = calls.find((c) => c.op === "update")!;
    expect(upd.args[0]).toEqual({ superseded_at: null, superseded_by: null });
    expect(upd.filters).toEqual(
      expect.arrayContaining([["eq", "claim_id", "c1"], ["in", "superseded_by", ["n1"]]]),
    );
    const ev = calls.find((c) => c.op === "insert")!;
    expect(ev.args[0]).toEqual({
      claim_id: "c1", type: "document_restored", payload_json: { ids: ["o1"], replacer_removed: ["n1"] },
    });
  });

  it("nothing it replaced → no event, []", async () => {
    const { svc, calls } = fakeSvc({ updated: [] });
    expect(await restoreReplacedBy(svc, args)).toEqual([]);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("no ids → no query", async () => {
    const { svc, calls } = fakeSvc();
    expect(await restoreReplacedBy(svc, { ...args, replacerIds: [] })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("an error is reported and returns []", async () => {
    const { svc } = fakeSvc({ updateError: { message: "boom" } });
    expect(await restoreReplacedBy(svc, args)).toEqual([]);
    expect(reportError).toHaveBeenCalledWith("/test", { message: "boom" }, { claimId: "c1", step: "restore replaced" });
  });
});
