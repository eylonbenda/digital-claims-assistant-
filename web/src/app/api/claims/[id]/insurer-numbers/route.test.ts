import { beforeEach, describe, expect, it, vi } from "vitest";

let claim: { id: string } | null;
const updates: Record<string, unknown>[] = [];
const events: Record<string, unknown>[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: () => {
      const q = { select: () => q, eq: () => q, single: async () => ({ data: claim }) };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: () => ({
      update: (row: Record<string, unknown>) => ({ eq: async () => { updates.push(row); return { error: null }; } }),
      insert: async (row: Record<string, unknown>) => { events.push(row); return { error: null }; },
    }),
  }),
}));
vi.mock("@/lib/observability/report", () => ({ serverError: async () => Response.json({}, { status: 500 }) }));

const { PATCH } = await import("./route");

const patch = (body: unknown) =>
  PATCH(new Request("http://x/api/claims/c1/insurer-numbers", { method: "PATCH", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: "c1" }),
  });

describe("PATCH /api/claims/[id]/insurer-numbers", () => {
  beforeEach(() => {
    claim = { id: "c1" };
    updates.length = 0;
    events.length = 0;
  });

  it("stores the number as typed and records the change", async () => {
    const res = await patch({ insurer_claim_number: "0261200030296" });
    expect(res.status).toBe(200);
    expect(updates).toEqual([{ insurer_claim_number: "0261200030296" }]);
    expect(events[0]).toMatchObject({ claim_id: "c1", type: "insurer_numbers_updated" });
  });

  it("rejects a number that could never match", async () => {
    expect((await patch({ insurer_claim_number: "12" })).status).toBe(400);
    expect(updates).toHaveLength(0);
  });

  it("does not touch another business's claim", async () => {
    claim = null;
    expect((await patch({ insurer_claim_number: "0261200030296" })).status).toBe(404);
    expect(updates).toHaveLength(0);
  });
});
