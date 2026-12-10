import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const state = {
  agent: { id: "a1", name: "מוסך" } as { id: string; name: string } | null,
  claim: { id: "c1", pending: false } as { id: string; pending: boolean } | null,
  owned: [] as { id: string }[],
  filters: [] as string[],
  inserted: [] as Record<string, unknown>[],
};

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === "claim_shares") {
        return {
          insert: (row: Record<string, unknown>) => {
            state.inserted.push(row);
            return { select: () => ({ single: async () => ({ data: { token: "tok" }, error: null }) }) };
          },
        };
      }
      // claim_documents: record the filters the ownership check applies.
      const chain = {
        select: () => chain,
        is: () => chain,
        eq: (c: string, v: string) => (state.filters.push(`${c}=${v}`), chain),
        gte: (c: string) => (state.filters.push(`${c}>=`), chain),
        in: (c: string) => (state.filters.push(`${c} in`), chain),
        then: (ok: (v: unknown) => unknown) => ok({ data: state.owned, error: null }),
      };
      return chain;
    },
  }),
}));
vi.mock("@/lib/intake/load", () => ({
  loadIntakeAgent: async () => state.agent,
  findOpenClaimByPlate: async () => state.claim && { ...state.claim, hasPlate: true },
}));

import { POST } from "./route";

const post = (body: unknown) =>
  POST(new Request("http://x/api/intake/t/share", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ token: "ab".repeat(24) }),
  });

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
  state.agent = { id: "a1", name: "מוסך" };
  state.claim = { id: "c1", pending: false };
  state.owned = [];
  state.filters = [];
  state.inserted = [];
});

describe("POST /api/intake/[token]/share", () => {
  it("makes a link scoped to exactly the session's photos", async () => {
    state.owned = [{ id: ID(1) }, { id: ID(2) }];
    const res = await post({ plate: "12-345-67", doc_ids: [ID(1), ID(2)] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, token: "tok" });
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({ claim_id: "c1", doc_ids: [ID(1), ID(2)] });
    // Ownership is checked on this claim, car photos only, recent only, these ids.
    expect(state.filters).toEqual(["claim_id=c1", "type=car_photo", "uploaded_at>=", "id in"]);
  });

  it("refuses when any id is not one of this claim's fresh car photos", async () => {
    state.owned = [{ id: ID(1) }];
    expect((await post({ plate: "1234567", doc_ids: [ID(1), ID(9)] })).status).toBe(400);
    expect(state.inserted).toEqual([]);
  });

  it("refuses bad input, an unknown car and a dead link", async () => {
    expect((await post({ plate: "1234567", doc_ids: [] })).status).toBe(400);
    expect((await post({ plate: "x", doc_ids: [ID(1)] })).status).toBe(400);
    state.claim = null;
    expect((await post({ plate: "1234567", doc_ids: [ID(1)] })).status).toBe(409);
    state.agent = null;
    expect((await post({ plate: "1234567", doc_ids: [ID(1)] })).status).toBe(404);
    expect(state.inserted).toEqual([]);
  });
});
