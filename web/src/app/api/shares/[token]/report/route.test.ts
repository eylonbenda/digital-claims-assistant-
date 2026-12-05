import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  share: { id: "s1", claim_id: "c1", expires_at: "2027-01-01T00:00:00Z" } as { id: string; claim_id: string; expires_at: string } | null,
  claim: { id: "c1", status: "submitted", claim_type: "unknown" } as { id: string; status: string; claim_type: string } | null,
  uploads: 0,
  events: [] as { type: string; payload_json: Record<string, string> }[],
};

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (t: string) => {
      if (t === "claims") {
        const chain = { select: () => chain, eq: () => chain, single: async () => ({ data: state.claim }) };
        return chain;
      }
      // claim_events: the cap's count read, and the audit insert.
      const count = { eq: () => count, then: (ok: (v: unknown) => unknown) => ok({ count: state.uploads, error: null }) };
      return {
        select: () => count,
        insert: async (row: { type: string; payload_json: Record<string, string> }) => (state.events.push(row), { error: null }),
      };
    },
  }),
}));

vi.mock("@/lib/shares/load", () => ({ loadActiveShare: async () => state.share }));

const storeClaimDocument = vi.fn(async (..._a: unknown[]) => ({ id: "d1", path: "c1/appraiser_report/1.pdf" }));
vi.mock("@/lib/claims/store-document", () => ({ storeClaimDocument: (...a: unknown[]) => storeClaimDocument(...a) }));
const runEngine = vi.fn(async (..._a: unknown[]) => null);
vi.mock("@/lib/tasks/runner", () => ({ runEngine: (...a: unknown[]) => runEngine(...a) }));
const supersedeOthers = vi.fn(async (..._a: unknown[]) => []);
vi.mock("@/lib/claims/replace", () => ({ supersedeOthers: (...a: unknown[]) => supersedeOthers(...a) }));
const recordDocAmounts = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock("@/lib/demand/suggest-on-file", () => ({
  wantsDocAmounts: (_type: string, claimType: string) => claimType === "third_party_report",
  recordDocAmounts: (...a: unknown[]) => recordDocAmounts(...a),
}));

import { POST } from "./route";

const TOKEN = "a".repeat(48);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3]);

function post(file: File | null, extra: Record<string, string> = {}) {
  const body = new FormData();
  if (file) body.set("file", file);
  for (const [k, v] of Object.entries(extra)) body.set(k, v);
  return POST(new Request("http://x/api/shares/t/report", { method: "POST", body }), {
    params: Promise.resolve({ token: TOKEN }),
  });
}
const pdf = () => new File([PDF], "report.pdf", { type: "application/pdf" });

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
  state.share = { id: "s1", claim_id: "c1", expires_at: "2027-01-01T00:00:00Z" };
  state.claim = { id: "c1", status: "submitted", claim_type: "unknown" };
  state.uploads = 0;
  state.events = [];
  vi.clearAllMocks();
});

describe("POST /api/shares/[token]/report", () => {
  it("files the upload as the appraiser's report, whatever type the caller names", async () => {
    const res = await post(pdf(), { type: "id_card" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(storeClaimDocument.mock.calls[0].slice(1, 3)).toEqual(["c1", "appraiser_report"]);
    expect(runEngine).toHaveBeenCalledWith("c1", { type: "doc_uploaded", docType: "appraiser_report" });
    expect(supersedeOthers).toHaveBeenCalledTimes(1);
    expect(state.events).toEqual([{ claim_id: "c1", type: "share_report_uploaded", payload_json: { share_id: "s1", doc_id: "d1" } }]);
    expect(recordDocAmounts).not.toHaveBeenCalled();
  });

  it("reads the amounts off the report on a demand claim", async () => {
    state.claim = { id: "c1", status: "submitted", claim_type: "third_party_report" };
    expect((await post(pdf())).status).toBe(200);
    expect(recordDocAmounts).toHaveBeenCalledTimes(1);
  });

  it("stores nothing for a revoked, expired or unknown link", async () => {
    state.share = null;
    expect((await post(pdf())).status).toBe(404);
    expect(storeClaimDocument).not.toHaveBeenCalled();
  });

  it("answers a closed claim like a dead link", async () => {
    state.claim = { id: "c1", status: "closed", claim_type: "unknown" };
    expect((await post(pdf())).status).toBe(404);
    expect(storeClaimDocument).not.toHaveBeenCalled();
  });

  it("rejects a missing file and a file that is not a document", async () => {
    expect((await post(null)).status).toBe(400);
    const exe = new File([new Uint8Array(32).fill(0x4d)], "report.pdf", { type: "application/pdf" });
    expect((await post(exe)).status).toBe(415);
    expect(storeClaimDocument).not.toHaveBeenCalled();
  });

  it("stops accepting files once the link's cap is reached", async () => {
    state.uploads = 10;
    expect((await post(pdf())).status).toBe(429);
    expect(storeClaimDocument).not.toHaveBeenCalled();
  });
});
