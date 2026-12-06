import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { EmailRow } from "./ingest";
import { supabaseEmailStore } from "./store";

const ROW: EmailRow = {
  id: "e1", agent_id: "a1", claim_id: null, direction: "inbound", kind: "insurer", provider_id: "p1",
  message_id: "<m@fnx.co.il>", in_reply_to: null, from_addr: "dana@fnx.co.il", to_addrs: [], cc_addrs: [],
  subject: "s", text_body: null, match_method: null, attachments_dropped: false,
  reply_to: "dana@fnx.co.il", references: ["<a@x>"],
};

// A claim_emails client that rejects the insert while the 018 columns are missing.
function fakeSvc(has018: boolean, code = "PGRST204") {
  const inserted: Record<string, unknown>[] = [];
  const svc = {
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        if (!has018 && ("reply_to" in row || "references" in row)) {
          return { error: { code, message: "Could not find the 'reply_to' column of 'claim_emails' in the schema cache" } };
        }
        inserted.push(row);
        return { error: null };
      },
    }),
  } as unknown as SupabaseClient;
  return { svc, inserted };
}

describe("supabaseEmailStore.insertEmail", () => {
  it("writes reply_to and references once migration 018 is applied", async () => {
    const { svc, inserted } = fakeSvc(true);
    await supabaseEmailStore(svc).insertEmail(ROW);
    expect(inserted[0]).toMatchObject({ reply_to: "dana@fnx.co.il", references: ["<a@x>"] });
  });

  it("still stores the email before migration 018", async () => {
    for (const code of ["PGRST204", "42703"]) {
      const { svc, inserted } = fakeSvc(false, code);
      await supabaseEmailStore(svc).insertEmail(ROW);
      expect(inserted).toHaveLength(1);
      expect(inserted[0]).not.toHaveProperty("reply_to");
      expect(inserted[0]).not.toHaveProperty("references");
      expect(inserted[0].message_id).toBe("<m@fnx.co.il>");
    }
  });

  it("does not swallow an unrelated insert error", async () => {
    const svc = {
      from: () => ({ insert: async () => ({ error: { code: "23505", message: "duplicate key" } }) }),
    } as unknown as SupabaseClient;
    await expect(supabaseEmailStore(svc).insertEmail(ROW)).rejects.toMatchObject({ code: "23505" });
  });
});

// A claims client for insurerRefs: select → eq → or resolves to the given result.
function refsSvc(result: { data: unknown; error: unknown }) {
  const chain = { select: () => chain, eq: () => chain, or: async () => result };
  return { from: () => chain } as unknown as SupabaseClient;
}

describe("supabaseEmailStore.insurerRefs", () => {
  it("maps the stored numbers and whether the claim is closed", async () => {
    const svc = refsSvc({
      data: [{ id: "c1", status: "closed", insurer_claim_number: "0261200030296", insurer_policy_number: null }],
      error: null,
    });
    expect(await supabaseEmailStore(svc).insurerRefs("a1")).toEqual([
      { claimId: "c1", claimNumber: "0261200030296", policyNumber: null, closed: true },
    ]);
  });

  it("matches without them before migration 022, instead of failing every message", async () => {
    const svc = refsSvc({ data: null, error: { code: "42703", message: "column claims.insurer_claim_number does not exist" } });
    expect(await supabaseEmailStore(svc).insurerRefs("a1")).toEqual([]);
  });

  it("throws any other read error, so the provider retries", async () => {
    const svc = refsSvc({ data: null, error: { code: "57014", message: "timeout" } });
    await expect(supabaseEmailStore(svc).insurerRefs("a1")).rejects.toMatchObject({ code: "57014" });
  });
});
