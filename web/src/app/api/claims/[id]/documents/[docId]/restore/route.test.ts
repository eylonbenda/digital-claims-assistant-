import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  user: { id: "u1" } as { id: string } | null,
  claim: { id: "c1", status: "in_progress" } as { id: string; status: string } | null,
  doc: null as { id: string; type: string; superseded_at: string | null } | null,
  writes: [] as unknown[],
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from: (t: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: t === "claims" ? state.claim : state.doc }) };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (t: string) => ({
      update: (v: unknown) => ({
        eq: async (_c: string, id: string) => (state.writes.push(["update", t, v, id]), { error: null }),
      }),
      insert: async (v: unknown) => (state.writes.push(["insert", t, v]), { error: null }),
    }),
  }),
}));
vi.mock("@/lib/observability/report", () => ({
  reportError: vi.fn(),
  serverError: async () => Response.json({ error: "server" }, { status: 500 }),
}));

const { POST } = await import("./route");
const restore = () =>
  POST(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ id: "c1", docId: "o1" }) });

describe("POST /api/claims/[id]/documents/[docId]/restore", () => {
  beforeEach(() => {
    state.user = { id: "u1" };
    state.claim = { id: "c1", status: "in_progress" };
    state.doc = { id: "o1", type: "vehicle_reg", superseded_at: "2026-11-30T10:00:00Z" };
    state.writes = [];
  });

  it("clears superseded_at and superseded_by and writes document_restored", async () => {
    const res = await restore();
    expect(res.status).toBe(200);
    expect(state.writes).toEqual([
      ["update", "claim_documents", { superseded_at: null, superseded_by: null }, "o1"],
      ["insert", "claim_events", { claim_id: "c1", type: "document_restored", payload_json: { id: "o1", type: "vehicle_reg" } }],
    ]);
  });

  it("an active row is a no-op 200", async () => {
    state.doc = { id: "o1", type: "vehicle_reg", superseded_at: null };
    expect((await restore()).status).toBe(200);
    expect(state.writes).toEqual([]);
  });

  it("closed claim → 409", async () => {
    state.claim = { id: "c1", status: "closed" };
    expect((await restore()).status).toBe(409);
    expect(state.writes).toEqual([]);
  });

  it("invisible doc → 404", async () => {
    state.doc = null;
    expect((await restore()).status).toBe(404);
  });

  it("unauthenticated → 401", async () => {
    state.user = null;
    expect((await restore()).status).toBe(401);
  });
});
