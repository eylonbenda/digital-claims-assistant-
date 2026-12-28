import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadQueue } from "./load";

let rows: Record<string, unknown[]>;
let failOn: string | null; // the table whose read returns an error

function svcFrom(table: string) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "not", "in", "neq", "is", "gte", "order", "range"]) q[m] = () => q;
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(
      failOn === table ? { data: null, error: { message: "boom" } } : { data: rows[table] ?? [], error: null },
    ).then(resolve);
  return q;
}

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: svcFrom }) }));

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const load = () => loadQueue("a1", "https://app.test", null);

describe("loadQueue", () => {
  beforeEach(() => {
    failOn = null;
    rows = {
      claims: [{
        id: "c1", client_name: "דנה כהן", client_phone: "0521234567", access_token: "tok1",
        claim_type: "third_party_report", created_at: daysAgo(20), checklist_state: {}, summary_json: null,
      }],
      tasks: [{
        id: "t1", claim_id: "c1", key: "chase_missing_docs", title: "להשלים מסמכים חסרים מהלקוח",
        due_at: daysAgo(2), status: "todo", source: "template",
      }],
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("proposes the due reminder when nothing holds it back", async () => {
    const q = await load();
    expect(q?.send.map((s) => s.task_id)).toEqual(["t1"]);
    expect(q?.waiting).toEqual([]);
  });

  it.each(["claim_events", "outbound_events"])("hides the queue when the %s read fails", async (table) => {
    failOn = table;
    expect(await load()).toBeNull();
  });

  const imported = () => {
    rows.claims = [{ ...(rows.claims[0] as object), summary_json: { imported: true } }];
  };

  it("an imported claim gets no client reminder, in any list", async () => {
    imported();
    expect(await load()).toEqual({ send: [], doToday: [], waiting: [] });
  });

  it("an imported claim keeps its other tasks", async () => {
    imported();
    rows.tasks = [...rows.tasks, {
      id: "t2", claim_id: "c1", key: "follow_up_tp_insurer", title: "מעקב",
      due_at: daysAgo(1), status: "todo", source: "template",
    }];
    const q = await load();
    expect(q?.send).toEqual([]);
    expect(q?.doToday.map((i) => i.task_id)).toEqual(["t2"]);
  });

  it("a recorded phone call holds the reminder back", async () => {
    const at = daysAgo(1);
    rows.claim_events = [{ claim_id: "c1", created_at: at, payload_json: { party: "client", how: "handled" } }];
    const q = await load();
    expect(q?.send).toEqual([]);
    expect(q?.waiting).toEqual([expect.objectContaining({ claim_id: "c1", since: at })]);
  });
});
