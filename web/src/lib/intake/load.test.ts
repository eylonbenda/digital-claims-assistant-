import { describe, expect, it } from "vitest";
import { findOrCreateIntake, loadIntakeAgent } from "./load";

type ClaimRow = { id: string; created_at: string; intake_pending: boolean; plate: string | null; collected_plate: string | null; form_plate: string | null };

// A just-enough Supabase fake: open claims for the plate match, the 24h count,
// the insert, and claim_events.
function fakeSvc(opts: { claims?: ClaimRow[]; createdToday?: number; agent?: { id: string; name: string | null } | null } = {}) {
  const writes: string[] = [];
  const svc = {
    writes,
    from(table: string) {
      if (table === "agents") {
        const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: opts.agent ?? null }) };
        return chain;
      }
      if (table === "claim_events") {
        return { insert: async (row: { type: string; payload_json: unknown }) => (writes.push(`event ${row.type} ${JSON.stringify(row.payload_json)}`), { error: null }) };
      }
      // claims
      return {
        select: (_cols: string, o?: { head?: boolean }) => {
          if (o?.head) {
            const count = { eq: () => count, not: () => count, gte: async () => ({ count: opts.createdToday ?? 0, error: null }) };
            return count;
          }
          const list = { eq: () => list, not: async () => ({ data: opts.claims ?? [], error: null }) };
          return list;
        },
        update: (row: { plate: string }) => {
          const chain = { eq: () => chain, is: async () => (writes.push(`set plate ${row.plate}`), { error: null }) };
          return chain;
        },
        insert: (row: { plate: string; intake_pending: boolean }) => {
          writes.push(`insert claim ${row.plate} pending=${row.intake_pending}`);
          return { select: () => ({ single: async () => ({ data: { id: "new" }, error: null }) }) };
        },
      };
    },
  };
  return svc;
}

const now = new Date("2026-12-10T10:00:00Z");
const row = (id: string, plates: Partial<ClaimRow>): ClaimRow => ({
  id, created_at: "2026-12-01T00:00:00Z", intake_pending: false, plate: null, collected_plate: null, form_plate: null, ...plates,
});

describe("findOrCreateIntake", () => {
  it("joins an open claim whose client typed the same plate", async () => {
    const svc = fakeSvc({ claims: [row("c1", { collected_plate: "12-345-67" })] });
    const r = await findOrCreateIntake(svc as never, "a1", "1234567", now);
    expect(r).toEqual({ ok: true, claimId: "c1", created: false });
    // The client's claim had no claims.plate: the workshop's is recorded.
    expect(svc.writes).toEqual(["set plate 1234567", 'event intake_received {"created":false}']);
  });

  it("opens a pending claim for an unknown plate", async () => {
    const svc = fakeSvc({ claims: [row("c1", { plate: "7654321" })] });
    const r = await findOrCreateIntake(svc as never, "a1", "1234567", now);
    expect(r).toEqual({ ok: true, claimId: "new", created: true });
    expect(svc.writes).toEqual(["insert claim 1234567 pending=true", 'event intake_received {"created":true}']);
  });

  it("stops opening claims once the day's cap is reached, but still joins existing ones", async () => {
    const capped = fakeSvc({ createdToday: 40 });
    expect(await findOrCreateIntake(capped as never, "a1", "1234567", now)).toEqual({ ok: false, reason: "limit" });
    expect(capped.writes).toEqual([]);

    const joined = fakeSvc({ createdToday: 40, claims: [row("c1", { plate: "1234567" })] });
    expect(await findOrCreateIntake(joined as never, "a1", "1234567", now)).toMatchObject({ ok: true, claimId: "c1" });
  });
});

describe("loadIntakeAgent", () => {
  it("never queries for a malformed token", async () => {
    const svc = fakeSvc({ agent: { id: "a1", name: "מוסך" } });
    expect(await loadIntakeAgent(svc as never, "not-a-token")).toBeNull();
    expect(await loadIntakeAgent(svc as never, "ab".repeat(24))).toEqual({ id: "a1", name: "מוסך" });
  });

  it("treats a blank business name as none", async () => {
    const svc = fakeSvc({ agent: { id: "a1", name: "  " } });
    expect(await loadIntakeAgent(svc as never, "ab".repeat(24))).toEqual({ id: "a1", name: null });
  });
});
