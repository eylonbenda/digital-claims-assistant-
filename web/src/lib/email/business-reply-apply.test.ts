import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailRow } from "./load";

const applyHandlingPlan = vi.fn();
const loadClaimEmails = vi.fn();
vi.mock("@/lib/handling/persist", () => ({ applyHandlingPlan }));
vi.mock("./load", () => ({ loadClaimEmails }));

const { markCompletionsFromBusinessReply } = await import("./business-reply-apply");

const INSURER = "claims@insurer.example.com";
const reply: EmailRow = {
  id: "e1", kind: "business", direction: "inbound", delivery_failed: false,
  from_addr: "office@garage.example.com", to_addrs: [INSURER], cc_addrs: [],
  subject: "[OpenTik] RE: הודעה על תאונה — רכב 12345678", text_body: "מצ\"ב",
  received_at: "2026-11-30T10:00:00Z", attachments_dropped: false, match_method: "subject_id",
  message_id: null, reply_to: null, references: null, handled_at: null, handled_as: null, forward_status: null,
  attachments: [{ id: "a1", filename: "license.jpg", url: null }],
};
const insurerMail: EmailRow = { ...reply, id: "e0", kind: "insurer", from_addr: INSURER, to_addrs: ["x@in.example.com"], attachments: [] };

// The tables the applier reads, by name; every query resolves to its row(s).
function fakeSvc(tables: Record<string, unknown>): SupabaseClient {
  const builder = (data: unknown) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "order"]) q[m] = () => q;
    q.maybeSingle = async () => ({ data, error: null });
    q.then = (res: (v: unknown) => unknown) => res({ data: Array.isArray(data) ? data : [data], error: null });
    return q;
  };
  return { from: (t: string) => builder(tables[t] ?? []) } as unknown as SupabaseClient;
}
const claim = (handling_status: string | null) => ({
  id: "c1", handling_status, checklist_state: {}, claim_type: "own_policy", status: "in_progress", summary_json: {},
});
const svc = (handling = "docs_requested") =>
  fakeSvc({
    claims: claim(handling),
    claim_events: [{ payload_json: { recipient: INSURER } }],
    claim_documents: [{ type: "accident_notice" }],
  });
const ids = { claimId: "c1", emailId: "e1" };

describe("markCompletionsFromBusinessReply", () => {
  beforeEach(() => {
    applyHandlingPlan.mockReset();
    applyHandlingPlan.mockResolvedValue({ ok: true, status: "sent" });
    loadClaimEmails.mockReset();
    loadClaimEmails.mockResolvedValue([reply, insurerMail]);
  });

  it("applies and passes the reply's emailId", async () => {
    expect(await markCompletionsFromBusinessReply(svc(), ids)).toBe("applied");
    expect(applyHandlingPlan).toHaveBeenCalledTimes(1);
    const [, , plan, opts] = applyHandlingPlan.mock.calls[0];
    expect(opts.emailId).toBe("e1");
    expect(plan.update.handling_status).toBe("sent");
  });

  it("skipped when the claim is not docs_requested", async () => {
    expect(await markCompletionsFromBusinessReply(svc("sent"), ids)).toBe("skipped");
    expect(applyHandlingPlan).not.toHaveBeenCalled();
  });

  it("skipped when the email is not on the claim", async () => {
    loadClaimEmails.mockResolvedValue([insurerMail]);
    expect(await markCompletionsFromBusinessReply(svc(), ids)).toBe("skipped");
    expect(applyHandlingPlan).not.toHaveBeenCalled();
  });

  it("skipped when the reply went to an appraiser who once mailed the alias, not the insurer", async () => {
    const appraiser = "appraiser@shamai.example.com";
    const fromAppraiser: EmailRow = { ...insurerMail, id: "e2", kind: "other", from_addr: appraiser };
    loadClaimEmails.mockResolvedValue([{ ...reply, to_addrs: [appraiser] }, insurerMail, fromAppraiser]);
    expect(await markCompletionsFromBusinessReply(svc(), ids)).toBe("skipped");
    expect(applyHandlingPlan).not.toHaveBeenCalled();
  });

  it("conflict is returned, not thrown", async () => {
    applyHandlingPlan.mockResolvedValue({ ok: false, conflict: true });
    expect(await markCompletionsFromBusinessReply(svc(), ids)).toBe("conflict");
  });

  it("an applyHandlingPlan error throws", async () => {
    applyHandlingPlan.mockResolvedValue({ ok: false, error: new Error("db down") });
    await expect(markCompletionsFromBusinessReply(svc(), ids)).rejects.toThrow("db down");
  });
});
