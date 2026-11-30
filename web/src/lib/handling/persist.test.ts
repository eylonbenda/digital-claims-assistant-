import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlingPlan } from "./apply";

vi.mock("@/lib/tasks/runner", () => ({ runEngine: vi.fn(async () => null) }));
vi.mock("@/lib/observability/report", () => ({ reportError: vi.fn(async () => {}) }));

type Call = { table: string; op: string; args: unknown[]; filters: [string, ...unknown[]][] };

let calls: Call[];
let claimsResult: { error: unknown; count: number | null };

// Every chained call answers with itself; awaiting resolves to the table's result.
function fakeSvc() {
  return {
    from(table: string) {
      const call: Call = { table, op: "", args: [], filters: [] };
      calls.push(call);
      const result =
        table === "claims" ? claimsResult : { error: null, count: 1 };
      const q: Record<string, unknown> = {};
      for (const m of ["update", "insert"]) {
        q[m] = vi.fn((...args: unknown[]) => {
          call.op = m;
          call.args = args;
          return q;
        });
      }
      for (const m of ["eq", "is", "neq", "like"]) {
        q[m] = vi.fn((...args: unknown[]) => {
          call.filters.push([m, ...args]);
          return q;
        });
      }
      q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
      return q;
    },
  } as unknown as SupabaseClient;
}

const claim = {
  id: "c1",
  handling_status: "sent" as string | null,
  checklist_state: {} as Record<string, boolean>,
  claim_type: "own_policy" as const,
  status: "open",
  summary_json: null,
};

const plan: HandlingPlan = {
  update: { handling_status: "docs_requested" },
  event: { type: "handling_changed", payload: { to: "docs_requested" } },
};

describe("applyHandlingPlan", () => {
  beforeEach(() => {
    calls = [];
    claimsResult = { error: null, count: 1 };
  });

  it("updates with compare-and-set on the validated status and writes the event", async () => {
    const { applyHandlingPlan } = await import("./persist");
    const res = await applyHandlingPlan(fakeSvc(), claim, plan, { emailId: null });
    expect(res).toEqual({ ok: true, status: "open" });
    const upd = calls.find((c) => c.table === "claims")!;
    expect(upd.args[0]).toEqual({ handling_status: "docs_requested" });
    expect(upd.filters).toContainEqual(["eq", "id", "c1"]);
    expect(upd.filters).toContainEqual(["eq", "handling_status", "sent"]);
    const ev = calls.find((c) => c.table === "claim_events")!;
    expect(ev.args[0]).toEqual({
      claim_id: "c1",
      type: "handling_changed",
      payload_json: { to: "docs_requested" },
    });
  });

  it("reports a conflict when the status changed", async () => {
    claimsResult = { error: null, count: 0 };
    const { applyHandlingPlan } = await import("./persist");
    const res = await applyHandlingPlan(fakeSvc(), claim, plan, { emailId: null });
    expect(res).toEqual({ ok: false, conflict: true });
    expect(calls.some((c) => c.table === "claim_events")).toBe(false);
  });

  it("marks the answered email handled with the new status", async () => {
    const { applyHandlingPlan } = await import("./persist");
    await applyHandlingPlan(fakeSvc(), claim, plan, { emailId: "e1" });
    const ev = calls.find((c) => c.table === "claim_events")!;
    expect(ev.args[0]).toMatchObject({ payload_json: { to: "docs_requested", email_id: "e1" } });
    const em = calls.find((c) => c.table === "claim_emails")!;
    expect(em.args[0]).toMatchObject({ handled_as: "docs_requested" });
    expect(em.filters).toContainEqual(["eq", "id", "e1"]);
  });
});
