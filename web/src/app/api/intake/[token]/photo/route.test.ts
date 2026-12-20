import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  agent: { id: "a1", name: "מוסך" } as { id: string; name: string } | null,
  claim: { id: "c1", pending: true } as { id: string; pending: boolean } | null,
  photos: 0,
};

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: () => {
      const count = { select: () => count, is: () => count, eq: () => count, then: (ok: (v: unknown) => unknown) => ok({ count: state.photos, error: null }) };
      return count;
    },
  }),
}));
vi.mock("@/lib/intake/load", () => ({
  loadIntakeAgent: async () => state.agent,
  findOpenClaimByPlate: async () => state.claim && { ...state.claim, hasPlate: true },
}));
const storeClaimDocument = vi.fn(async (..._a: unknown[]) => ({ id: "d1", path: "c1/car_photo/1.jpg" }));
vi.mock("@/lib/claims/store-document", () => ({ storeClaimDocument: (...a: unknown[]) => storeClaimDocument(...a) }));
const runEngine = vi.fn(async (..._a: unknown[]) => null);
vi.mock("@/lib/tasks/runner", () => ({ runEngine: (...a: unknown[]) => runEngine(...a) }));

import { POST } from "./route";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3]);

function post(bytes: Uint8Array<ArrayBuffer> | null, plate = "12-345-67") {
  const body = new FormData();
  body.set("plate", plate);
  if (bytes) body.set("file", new File([bytes], "car.jpg", { type: "image/jpeg" }));
  return POST(new Request("http://x/api/intake/t/photo", { method: "POST", body }), {
    params: Promise.resolve({ token: "ab".repeat(24) }),
  });
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
  state.agent = { id: "a1", name: "מוסך" };
  state.claim = { id: "c1", pending: true };
  state.photos = 0;
  vi.clearAllMocks();
});

describe("POST /api/intake/[token]/photo", () => {
  it("files a photo on a pending intake without starting the task engine", async () => {
    const res = await post(JPEG);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: "d1" });
    expect(storeClaimDocument.mock.calls[0].slice(1, 3)).toEqual(["c1", "car_photo"]);
    expect(runEngine).not.toHaveBeenCalled();
  });

  it("runs the engine when the photo joins a real claim", async () => {
    state.claim = { id: "c1", pending: false };
    expect((await post(JPEG)).status).toBe(200);
    expect(runEngine).toHaveBeenCalledWith("c1", { type: "doc_uploaded", docType: "car_photo" });
  });

  it("refuses a dead link, a PDF, a bad plate and an unregistered car", async () => {
    expect((await post(PDF)).status).toBe(415);
    expect((await post(JPEG, "abc")).status).toBe(400);
    expect((await post(null)).status).toBe(400);
    state.claim = null;
    expect((await post(JPEG)).status).toBe(409);
    state.agent = null;
    expect((await post(JPEG)).status).toBe(404);
    expect(storeClaimDocument).not.toHaveBeenCalled();
  });

  it("stops at the per-car photo cap", async () => {
    state.photos = 60;
    expect((await post(JPEG)).status).toBe(429);
    expect(storeClaimDocument).not.toHaveBeenCalled();
  });
});
