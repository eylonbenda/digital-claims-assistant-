import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlingPlan } from "./apply";

const runEngine = vi.fn(async (..._a: unknown[]): Promise<{ status: string } | null> => null);
vi.mock("@/lib/tasks/runner", () => ({ runEngine: (...a: unknown[]) => runEngine(...a) }));
vi.mock("@/lib/observability/report", () => ({ reportError: vi.fn(async () => {}) }));

type Call = { table: string; op: string; args: unknown[]; filters: [string, ...unknown[]][] };

let calls: Call[];
let taskInsertError: { code: string } | null;
let claimsResult: { error: unknown; count: number | null };

// Every chained call answers with itself; awaiting resolves to the table's result.
function fakeSvc() {
  return {
    from(table: string) {
      const call: Call = { table, op: "", args: [], filters: [] };
      calls.push(call);
      const result =
        table === "claims" ? claimsResult : { error: null, count: 1 };
      const insertResult = () =>
        table === "tasks" && taskInsertError ? { error: taskInsertError } : result;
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
      q.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve(call.op === "insert" ? insertResult() : result).then(resolve);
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
    runEngine.mockClear();
    runEngine.mockResolvedValue(null);
    taskInsertError = null;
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

  it("closes open follow-up tasks with an exactly-escaped LIKE pattern on revert", async () => {
    const { applyHandlingPlan } = await import("./persist");
    await applyHandlingPlan(fakeSvc(), claim, { ...plan, completeFollowUps: true }, { emailId: null });
    const t = calls.find((c) => c.table === "tasks")!;
    expect(t.filters).toContainEqual(["like", "key", "follow\\_up\\_%"]);
    expect(t.filters).toContainEqual(["neq", "status", "done"]);
  });

  it("completes the open follow-up task before inserting the new one, ignoring a 23505", async () => {
    taskInsertError = { code: "23505" };
    const { applyHandlingPlan } = await import("./persist");
    const res = await applyHandlingPlan(
      fakeSvc(),
      claim,
      { ...plan, followUp: { key: "follow_up_docs", title: "T", due_at: "2026-12-01" } },
      { emailId: null },
    );
    expect(res.ok).toBe(true);
    const tasks = calls.filter((c) => c.table === "tasks");
    expect(tasks.map((c) => c.op)).toEqual(["update", "insert"]);
    expect(tasks[0].filters).toContainEqual(["eq", "key", "follow_up_docs"]);
    expect(tasks[1].args[0]).toMatchObject({ claim_id: "c1", key: "follow_up_docs", track: "own_policy", source: "template" });
  });

  it("returns the engine status after a milestone tick", async () => {
    runEngine.mockResolvedValue({ status: "ready" });
    const { applyHandlingPlan } = await import("./persist");
    const res = await applyHandlingPlan(fakeSvc(), claim, { ...plan, milestoneTick: "m1" }, { emailId: null });
    expect(runEngine).toHaveBeenCalledWith("c1", { type: "milestone_ticked", key: "m1", done: true });
    expect(res).toEqual({ ok: true, status: "ready" });
    const upd = calls.find((c) => c.table === "claims")!;
    expect(upd.args[0]).toMatchObject({ checklist_state: { m1: true } });
  });

  it("reports the caller's label when marking the email handled fails", async () => {
    const { reportError } = await import("@/lib/observability/report");
    const svc = fakeSvc();
    const orig = svc.from.bind(svc);
    (svc as unknown as { from: unknown }).from = (t: string) => {
      const q = orig(t) as unknown as Record<string, unknown>;
      if (t === "claim_emails") q.then = (r: (v: unknown) => unknown) => Promise.resolve({ error: { m: 1 } }).then(r);
      return q;
    };
    const { applyHandlingPlan } = await import("./persist");
    await applyHandlingPlan(svc, claim, plan, { emailId: "e1", where: "/api/x" });
    expect(reportError).toHaveBeenCalledWith("/api/x", expect.anything(), expect.objectContaining({ claimId: "c1" }));
  });
});
