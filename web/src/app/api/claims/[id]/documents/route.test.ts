import { beforeEach, describe, expect, it, vi } from "vitest";

const supersedeOthers = vi.fn();
const storeClaimDocument = vi.fn();
const detectDocType = vi.fn();
let claim: { id: string; status: string; claim_type: string } | null;

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: () => {
      const q = { select: () => q, eq: () => q, single: async () => ({ data: claim }) };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));
vi.mock("@/lib/files/sniff", () => ({ sniffFileType: () => "jpeg" }));
vi.mock("@/lib/claims/store-document", () => ({ storeClaimDocument }));
vi.mock("@/lib/tasks/runner", () => ({ runEngine: async () => null }));
vi.mock("@/lib/observability/report", () => ({ reportError: vi.fn(), serverError: async () => Response.json({}, { status: 500 }) }));
vi.mock("@/lib/ai/classify-document", () => ({ detectDocType }));
vi.mock("@/lib/demand/suggest-on-file", () => ({ wantsDocAmounts: () => false, recordDocAmounts: vi.fn() }));
vi.mock("@/lib/claims/replace", () => ({ supersedeOthers }));

const { POST } = await import("./route");

function upload(type: string) {
  const fd = new FormData();
  fd.append("type", type);
  fd.append("file", new File([new Uint8Array([1, 2, 3])], "licence.jpg", { type: "image/jpeg" }));
  return POST(new Request("http://x/api/claims/c1/documents", { method: "POST", body: fd }), {
    params: Promise.resolve({ id: "c1" }),
  });
}

describe("POST /api/claims/[id]/documents — replace", () => {
  beforeEach(() => {
    claim = { id: "c1", status: "in_progress", claim_type: "own_policy" };
    supersedeOthers.mockReset();
    storeClaimDocument.mockReset();
    storeClaimDocument.mockResolvedValue({ id: "n1", path: "c1/x/1.jpg" });
    detectDocType.mockReset();
  });

  it("a single-file upload returns what it replaced", async () => {
    const old = [{ id: "o1", uploaded_at: "2026-11-20T10:00:00Z" }];
    supersedeOthers.mockResolvedValue(old);
    const res = await upload("vehicle_reg");
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toEqual(old);
    expect(supersedeOthers.mock.calls[0][1]).toMatchObject({ claimId: "c1", type: "vehicle_reg", newId: "n1" });
  });

  it("an auto upload replaces under the detected type", async () => {
    detectDocType.mockResolvedValue({ type: "vehicle_reg", detected: true });
    supersedeOthers.mockResolvedValue([]);
    const res = await upload("auto");
    expect((await res.json()).replaced).toEqual([]);
    expect(supersedeOthers.mock.calls[0][1]).toMatchObject({ type: "vehicle_reg" });
  });

  it("a car photo returns replaced: []", async () => {
    supersedeOthers.mockResolvedValue([]);
    const res = await upload("car_photo");
    expect((await res.json()).replaced).toEqual([]);
  });
});
