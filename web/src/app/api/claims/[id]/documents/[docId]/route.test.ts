import { beforeEach, describe, expect, it, vi } from "vitest";

// Minimal chainable Supabase fakes. The auth client answers the ownership reads
// (claims / claim_documents — RLS-scoped in prod); the service client records writes.
const state = {
  user: { id: "u1" } as { id: string } | null,
  claim: { id: "c1", status: "submitted" } as { id: string; status: string } | null,
  doc: { id: "d1", type: "drivers_license", storage_path: "c1/drivers_license/1.jpg", uploaded_at: "2026-11-28T10:00:00Z" } as
    | { id: string; type: string; storage_path: string; uploaded_at: string }
    | null,
  // Other rows filed on the same file (a report that holds the fee invoice).
  siblings: [] as { id: string; type: string; storage_path: string; uploaded_at: string }[],
  writes: [] as string[],
};

type Row = { type: string; payload_json?: { type?: string } };

function readChain(table: string) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    single: async () => ({ data: table === "claims" ? state.claim : state.doc }),
  };
  return chain;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from: (t: string) => readChain(t),
  }),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (t: string) => ({
      // The rows on the document's file: the document itself plus its siblings.
      select: () => {
        const chain = { eq: () => chain, then: (ok: (v: unknown) => unknown) => ok({ data: [state.doc, ...state.siblings], error: null }) };
        return chain;
      },
      delete: () => ({
        in: async (_c: string, ids: string[]) => (state.writes.push(`delete ${t} ${ids.join(",")}`), { error: null }),
      }),
      update: (v: { type: string }) => ({
        eq: async () => (state.writes.push(`update ${t} ${v.type}`), { error: null }),
      }),
      insert: async (v: Row | Row[]) => {
        for (const e of Array.isArray(v) ? v : [v]) {
          const of = Array.isArray(v) && e.payload_json?.type ? ` ${e.payload_json.type}` : "";
          state.writes.push(`insert ${t} ${e.type}${of}`);
        }
        return { error: null };
      },
    }),
    storage: {
      from: () => ({
        remove: async (paths: string[]) => (state.writes.push(`remove ${paths[0]}`), { error: null }),
      }),
    },
  }),
}));

const runEngine = vi.fn(async () => null);
const supersedeOthers = vi.fn(async (..._a: unknown[]) => [] as { id: string; uploaded_at: string }[]);
const restoreReplacedBy = vi.fn(async (_svc: unknown, a: { replacerIds: string[] }) => {
  state.writes.push(`restore replaced-by ${a.replacerIds.join(",")}`);
  return [] as string[];
});
vi.mock("@/lib/claims/replace", () => ({
  supersedeOthers: (...a: unknown[]) => supersedeOthers(...a),
  restoreReplacedBy: (...a: [unknown, { replacerIds: string[] }]) => restoreReplacedBy(...a),
}));
vi.mock("@/lib/tasks/runner", () => ({ runEngine: (...a: unknown[]) => runEngine(...(a as [])) }));
vi.mock("@/lib/observability/report", () => ({
  reportError: async () => {},
  serverError: async () => Response.json({ error: "server" }, { status: 500 }),
}));

const { DELETE, PATCH } = await import("./route");

const ctx = { params: Promise.resolve({ id: "c1", docId: "d1" }) };
const patch = (body: unknown) =>
  PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), ctx);

beforeEach(() => {
  state.user = { id: "u1" };
  state.claim = { id: "c1", status: "submitted" };
  state.doc = { id: "d1", type: "drivers_license", storage_path: "c1/drivers_license/1.jpg", uploaded_at: "2026-11-28T10:00:00Z" };
  state.siblings = [];
  state.writes = [];
  runEngine.mockClear();
  supersedeOthers.mockClear();
  restoreReplacedBy.mockClear();
});

describe("a misfiled replacement corrected or removed brings the old file back", () => {
  it("retyping a file away from its type restores what it replaced, first", async () => {
    state.doc = { id: "d1", type: "vehicle_reg", storage_path: "c1/vehicle_reg/1.jpg", uploaded_at: "2026-11-30T10:00:00Z" };
    expect((await patch({ type: "car_photo" })).status).toBe(200);
    expect(state.writes[0]).toBe("restore replaced-by d1");
  });

  it("deleting a file restores what it (or a filing on it) replaced, before the rows go", async () => {
    state.doc = { id: "d1", type: "vehicle_reg", storage_path: "c1/vehicle_reg/1.jpg", uploaded_at: "2026-11-30T10:00:00Z" };
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(200);
    expect(state.writes.slice(0, 2)).toEqual(["restore replaced-by d1", "delete claim_documents d1"]);
  });
});

describe("PATCH — retype replaces", () => {
  it("retyping into a single-file type replaces the older one", async () => {
    const old = [{ id: "o1", uploaded_at: "2026-11-20T10:00:00Z" }];
    supersedeOthers.mockResolvedValueOnce(old);
    const res = await patch({ type: "vehicle_reg" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, type: "vehicle_reg", replaced: old });
    expect(supersedeOthers.mock.calls[0][1]).toMatchObject({ claimId: "c1", type: "vehicle_reg", newId: "d1" });
  });
});

describe("DELETE /api/claims/[id]/documents/[docId]", () => {
  it("deletes the row, then the Storage object, and logs the event", async () => {
    const res = await DELETE(new Request("http://x"), ctx);
    expect(res.status).toBe(200);
    expect(state.writes).toEqual([
      "restore replaced-by d1",
      "delete claim_documents d1",
      "remove c1/drivers_license/1.jpg",
      "insert claim_events document_deleted drivers_license",
    ]);
  });

  it("the report a fee invoice was filed from: both rows and the file go", async () => {
    const path = "c1/appraiser_report/1.pdf";
    state.doc = { id: "d1", type: "appraiser_report", storage_path: path, uploaded_at: "2026-11-28T10:00:00Z" };
    state.siblings = [{ id: "f1", type: "assessor_fee_invoice", storage_path: path, uploaded_at: "2026-11-28T10:00:09Z" }];
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(200);
    expect(state.writes).toEqual([
      "restore replaced-by d1,f1",
      "delete claim_documents d1,f1",
      `remove ${path}`,
      "insert claim_events document_deleted appraiser_report",
      "insert claim_events document_deleted assessor_fee_invoice",
    ]);
  });

  it("the fee invoice filed from a report: only its row; the file stays", async () => {
    const path = "c1/appraiser_report/1.pdf";
    state.doc = { id: "d1", type: "assessor_fee_invoice", storage_path: path, uploaded_at: "2026-11-28T10:00:09Z" };
    state.siblings = [{ id: "r1", type: "appraiser_report", storage_path: path, uploaded_at: "2026-11-28T10:00:00Z" }];
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(200);
    expect(state.writes).toEqual([
      "restore replaced-by d1",
      "delete claim_documents d1",
      "insert claim_events document_deleted assessor_fee_invoice",
    ]);
  });

  it("401 without a session", async () => {
    state.user = null;
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(401);
    expect(state.writes).toEqual([]);
  });

  it("404 for a document the agent can't see (another agent's claim)", async () => {
    state.doc = null;
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(404);
    expect(state.writes).toEqual([]);
  });

  it("409 on a closed claim", async () => {
    state.claim = { id: "c1", status: "closed" };
    expect((await DELETE(new Request("http://x"), ctx)).status).toBe(409);
    expect(state.writes).toEqual([]);
  });
});

describe("PATCH /api/claims/[id]/documents/[docId]", () => {
  it("re-files the document and lets the engine react to the new type", async () => {
    const res = await patch({ type: "vehicle_reg" });
    expect(res.status).toBe(200);
    expect(state.writes).toEqual([
      "restore replaced-by d1",
      "update claim_documents vehicle_reg",
      "insert claim_events document_retyped",
    ]);
    expect(runEngine).toHaveBeenCalledWith("c1", { type: "doc_uploaded", docType: "vehicle_reg" });
  });

  it("400 on a type outside the agent list", async () => {
    expect((await patch({ type: "nope" })).status).toBe(400);
    expect(state.writes).toEqual([]);
  });

  it("no-op when the type is unchanged", async () => {
    expect((await patch({ type: "drivers_license" })).status).toBe(200);
    expect(state.writes).toEqual([]);
  });
});
