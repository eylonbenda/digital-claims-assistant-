import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; claim_id: string; kind: string; insurer: string | null; storage_path: string };

let rows: Row[];
let objects: Set<string>;
let uploadError: unknown;
let nextId: number;
const filled: { insurer: string; data: unknown }[] = [];
const reportError = vi.fn(async () => {});

// In-memory generated_forms + storage bucket, enough for the store's queries.
function table() {
  const filters: [string, string, unknown][] = [];
  let op: "select" | "delete" = "select";
  let pending: Row | null = null;
  const match = (r: Row) =>
    filters.every(([m, c, v]) =>
      m === "eq" ? r[c as keyof Row] === v : m === "neq" ? r[c as keyof Row] !== v : (v as unknown[]).includes(r[c as keyof Row]),
    );
  const run = () => {
    if (pending) {
      rows.push(pending);
      return { data: { id: pending.id }, error: null };
    }
    const hit = rows.filter(match);
    if (op === "delete") rows = rows.filter((r) => !hit.includes(r));
    return { data: hit, error: null };
  };
  const q: Record<string, unknown> = {
    select: () => q,
    insert: (r: Omit<Row, "id">) => ((pending = { id: `f${nextId++}`, ...r }), q),
    delete: () => ((op = "delete"), q),
    eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), q),
    neq: (c: string, v: unknown) => (filters.push(["neq", c, v]), q),
    in: (c: string, v: unknown) => (filters.push(["in", c, v]), q),
    single: async () => run(),
    then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
  };
  return q;
}
const svc = {
  from: () => table(),
  storage: {
    from: () => ({
      upload: async (path: string) => {
        if (uploadError) return { error: uploadError };
        objects.add(path);
        return { error: null };
      },
      remove: async (paths: string[]) => {
        paths.forEach((p) => objects.delete(p));
        return { error: null };
      },
    }),
  },
};

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => svc }));
vi.mock("@/lib/observability/report", () => ({ reportError }));
vi.mock("./index", () => ({
  templates: { menora: { insurer: "menora" }, harel: { insurer: "harel" } },
  fillForm: async (t: { insurer: string }, data: unknown) => {
    filled.push({ insurer: t.insurer, data });
    return new Uint8Array([1]);
  },
}));

const { refreshStoredAccidentNotices, storeAccidentNotice } = await import("./store");

const form = (id: string, insurer: string | null, kind = "accident_notice", claim_id = "c1"): Row => ({
  id,
  claim_id,
  kind,
  insurer,
  storage_path: `${claim_id}/forms/${id}.pdf`,
});

beforeEach(() => {
  rows = [];
  objects = new Set();
  uploadError = null;
  nextId = 100;
  filled.length = 0;
  reportError.mockClear();
});

describe("storeAccidentNotice", () => {
  it("keeps exactly the new copy for that insurer and leaves other forms alone", async () => {
    rows = [form("old", "menora"), form("h", "harel"), form("d", null, "demand_form"), form("x", "menora", "accident_notice", "c2")];
    rows.forEach((r) => objects.add(r.storage_path));

    await storeAccidentNotice(svc as never, "c1", "menora", new Uint8Array([1]));

    const menora = rows.filter((r) => r.claim_id === "c1" && r.insurer === "menora");
    expect(menora).toHaveLength(1);
    expect(menora[0].id).not.toBe("old");
    expect(objects.has(menora[0].storage_path)).toBe(true);
    expect(objects.has("c1/forms/old.pdf")).toBe(false);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(["h", "d", "x"]));
  });

  it("keeps the old copy when the upload fails", async () => {
    rows = [form("old", "menora")];
    uploadError = new Error("storage down");
    await expect(storeAccidentNotice(svc as never, "c1", "menora", new Uint8Array([1]))).rejects.toThrow();
    expect(rows.map((r) => r.id)).toEqual(["old"]);
  });
});

describe("refreshStoredAccidentNotices", () => {
  const edited = { assessor_name: "שמאי בדיקה", driver: { license_number: "1234567", license_date: "2010-05-01" } };

  it("refills each stored insurer's form from the edited data", async () => {
    rows = [form("m", "menora"), form("h", "harel"), form("d", null, "demand_form")];
    const out = await refreshStoredAccidentNotices("c1", edited);
    expect(out.sort()).toEqual(["harel", "menora"]);
    expect(filled.every((f) => f.data === edited)).toBe(true);
    expect(rows.filter((r) => ["m", "h"].includes(r.id))).toHaveLength(0);
    expect(rows.filter((r) => r.kind === "accident_notice")).toHaveLength(2);
  });

  it("creates no form when the case file has none", async () => {
    expect(await refreshStoredAccidentNotices("c1", edited)).toEqual([]);
    expect(filled).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });

  it("skips an insurer with no template and never throws", async () => {
    rows = [form("u", "unknown_insurer"), form("m", "menora")];
    uploadError = new Error("storage down");
    await expect(refreshStoredAccidentNotices("c1", edited)).resolves.toEqual([]);
    expect(filled.map((f) => f.insurer)).toEqual(["menora"]);
    expect(reportError).toHaveBeenCalled();
  });
});
