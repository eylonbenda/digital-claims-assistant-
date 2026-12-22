import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { table: string; op: string; payload: unknown; filters: unknown[][] };

let user: { id: string } | null;
let agent: { id: string } | null;
let failOn: string | null; // "<table>:<op>" that returns an error
let calls: Call[];
const reportError = vi.fn();

function svcFrom(table: string) {
  const call: Call = { table, op: "select", payload: null, filters: [] };
  const result = () => {
    if (failOn === `${table}:${call.op}`) return { data: null, error: { message: "boom" } };
    if (table === "agents") return { data: agent, error: null };
    if (table === "claims" && call.op === "insert") return { data: { id: "c-new" }, error: null };
    return { data: null, error: null };
  };
  const q: Record<string, unknown> = {};
  for (const op of ["insert", "delete", "update"]) {
    q[op] = (payload?: unknown) => (Object.assign(call, { op, payload }), calls.push(call), q);
  }
  for (const m of ["select", "eq"]) q[m] = (...a: unknown[]) => (call.filters.push([m, ...a]), q);
  q.maybeSingle = async () => result();
  q.single = async () => result();
  q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve);
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: svcFrom }) }));
vi.mock("@/lib/observability/report", () => ({
  reportError,
  serverError: async () => Response.json({ error: "server" }, { status: 500 }),
}));

const BODY = {
  client_name: "דנה כהן",
  claim_type: "third_party_report",
  insurer: "ayalon",
  recipient: "kalgimel@ayalon-ins.co.il",
  sent_on: "2026-11-30",
  status: "sent",
  tp_plate: "8765432",
};

async function post(body: unknown = BODY) {
  const { POST } = await import("./route");
  return POST(new Request("http://localhost/api/claims/existing", { method: "POST", body: JSON.stringify(body) }));
}
const of = (table: string, op: string) => calls.filter((c) => c.table === table && c.op === op);

describe("POST /api/claims/existing", () => {
  beforeEach(() => {
    user = { id: "u1" };
    agent = { id: "a1" };
    failOn = null;
    calls = [];
    reportError.mockReset();
  });

  it("refuses an unauthenticated request", async () => {
    user = null;
    expect((await post()).status).toBe(401);
  });

  it("adds the claim, its send record, the third party and the follow-up", async () => {
    const res = await post();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "c-new" });

    expect(of("claims", "insert")[0].payload).toMatchObject({
      agent_id: "a1", handling_status: "sent", at_fault_insurer: "ayalon",
    });
    const events = of("claim_events", "insert")[0].payload as { claim_id: string; type: string }[];
    expect(events.map((e) => [e.claim_id, e.type])).toEqual([
      ["c-new", "submission_confirmed"],
      ["c-new", "claim_imported"],
    ]);
    expect(of("third_parties", "insert")[0].payload).toEqual({ claim_id: "c-new", plate: "8765432", insurer: "ayalon" });
    expect(of("tasks", "insert")[0].payload).toMatchObject({
      claim_id: "c-new", key: "follow_up_tp_insurer", source: "template", track: "third_party_report",
    });
  });

  it("answers 400 with the reason, writing nothing, on a bad form", async () => {
    const res = await post({ ...BODY, recipient: "x" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("כתובת המייל של המבטחת אינה תקינה");
    expect(calls.filter((c) => c.op !== "select")).toHaveLength(0);
  });

  it("needs a business that already exists", async () => {
    agent = null;
    expect((await post()).status).toBe(400);
    expect(of("claims", "insert")).toHaveLength(0);
  });

  it("removes the claim again when its send record cannot be written", async () => {
    failOn = "claim_events:insert";
    expect((await post()).status).toBe(500);
    expect(of("claims", "delete")[0].filters).toContainEqual(["eq", "id", "c-new"]);
    expect(of("tasks", "insert")).toHaveLength(0);
  });

  it("keeps the claim when only the follow-up task fails, and reports it", async () => {
    failOn = "tasks:insert";
    expect((await post()).status).toBe(201);
    expect(of("claims", "delete")).toHaveLength(0);
    expect(reportError).toHaveBeenCalledWith("POST /api/claims/existing", expect.anything(), expect.objectContaining({ step: "follow_up" }));
  });
});
