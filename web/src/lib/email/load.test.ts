import { describe, expect, test, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadClaimEmails } from "./load";

const ROW = {
  id: "e1", kind: "insurer", direction: "inbound", delivery_failed: false, from_addr: "a@b.co",
  to_addrs: [], subject: "s", text_body: "t", received_at: "2026-11-20T10:00:00Z",
  attachments_dropped: false, cc_addrs: [], claim_email_attachments: [],
};

type Res = { data: unknown; error: { message: string } | null };
// Answers the reads of loadClaimEmails in order: the rows, the handled state, the copy status.
function client(handled: Res, forward: Res = { data: [], error: null }, retry: Res = { data: null, error: { message: "still failing" } }): SupabaseClient {
  const results = [{ data: [ROW], error: null }, handled, forward, retry];
  const chain = () => {
    const result = results.shift();
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok) };
    q.select = () => q; q.eq = () => q; q.order = () => q; q.in = () => q;
    return q;
  };
  return { from: chain } as unknown as SupabaseClient;
}

describe("loadClaimEmails — handled state", () => {
  test("overlays what the clerk decided", async () => {
    const rows = await loadClaimEmails(
      client({ data: [{ id: "e1", handled_at: "2026-11-21T08:00:00Z", handled_as: "rejected" }], error: null }), "c1",
    );
    expect(rows?.[0]).toMatchObject({ handled_at: "2026-11-21T08:00:00Z", handled_as: "rejected" });
  });

  test("an unhandled email stays null", async () => {
    const rows = await loadClaimEmails(client({ data: [{ id: "e1", handled_at: null, handled_as: null }], error: null }), "c1");
    expect(rows?.[0]).toMatchObject({ handled_at: null, handled_as: null });
  });

  test("migration 015 missing: the correspondence still loads and nothing is pending", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const rows = await loadClaimEmails(client({ data: null, error: { message: "column does not exist" } }), "c1");
    expect(rows).toHaveLength(1);
    expect(rows?.[0].handled_at).toBe("2026-11-20T10:00:00Z");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("loadClaimEmails — mailbox copy status", () => {
  const ok = { data: [], error: null };
  test("overlays what happened to the copy", async () => {
    const rows = await loadClaimEmails(client(ok, { data: [{ id: "e1", forward_status: "failed" }], error: null }), "c1");
    expect(rows?.[0].forward_status).toBe("failed");
  });

  test("before migration 017 the mail still renders, with no copy status", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const rows = await loadClaimEmails(client(ok, { data: null, error: { message: "column forward_status does not exist" } }), "c1");
    expect(rows).toHaveLength(1);
    expect(rows?.[0].forward_status).toBeNull();
    expect(err.mock.calls.at(-1)?.[0]).toContain("017_claim_email_forward.sql");
    err.mockRestore();
  });

  test("an unknown value reads as no status", async () => {
    const rows = await loadClaimEmails(client(ok, { data: [{ id: "e1", forward_status: "weird" }], error: null }), "c1");
    expect(rows?.[0].forward_status).toBeNull();
  });
});

describe("loadClaimEmails — reply headers", () => {
  const ok = { data: [], error: null };
  test("overlays reply_to and references", async () => {
    const rows = await loadClaimEmails(
      client(ok, { data: [{ id: "e1", forward_status: null, reply_to: "claims@fnx.co.il", references: ["<a@fnx.co.il>", "<b@fnx.co.il>"] }], error: null }), "c1",
    );
    expect(rows?.[0]).toMatchObject({ reply_to: "claims@fnx.co.il", references: ["<a@fnx.co.il>", "<b@fnx.co.il>"] });
  });

  test("leaves them null when the overlay query fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const rows = await loadClaimEmails(client(ok, { data: null, error: { message: "column reply_to does not exist" } }), "c1");
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({ reply_to: null, references: null, forward_status: null });
    expect(err.mock.calls[0][0]).toContain("018");
    expect(err.mock.calls[1][0]).toContain("017");
    err.mockRestore();
  });

  test("017 applied, 018 missing: the copy status survives, the reply headers are null", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const rows = await loadClaimEmails(
      client(ok, { data: null, error: { message: "column reply_to does not exist" } }, { data: [{ id: "e1", forward_status: "failed" }], error: null }), "c1",
    );
    expect(rows?.[0]).toMatchObject({ forward_status: "failed", reply_to: null, references: null });
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0][0]).toContain("018");
    err.mockRestore();
  });
});
