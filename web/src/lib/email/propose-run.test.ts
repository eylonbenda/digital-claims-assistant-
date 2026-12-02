import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailRow } from "./load";
import { EV_EMAIL_ANALYZED, type EmailProposal, type ProposalEvent } from "./proposal";

const loadClaimEmails = vi.fn();
vi.mock("./load", () => ({ loadClaimEmails }));
vi.mock("@/lib/observability/report", () => ({ reportError: vi.fn() }));

const { proposalPlan, runEmailProposal, insurerEmailAiEnabled } = await import("./propose-run");

const mail: EmailRow = {
  id: "e1", kind: "insurer", direction: "inbound", delivery_failed: false,
  from_addr: "claims@insurer.example.com", to_addrs: ["x@in.example.com"], cc_addrs: [],
  subject: "תביעה 1234", text_body: "נא להעביר דוח שמאי", received_at: "2026-12-01T10:00:00Z",
  attachments_dropped: false, match_method: "subject_id", message_id: null, reply_to: null, references: null,
  handled_at: null, handled_as: null, forward_status: null, attachments: [],
};
const claim = { handlingEffective: "sent" as const, closed: false, claimType: "own_policy" };
const ev = (from: string): ProposalEvent => ({
  type: EV_EMAIL_ANALYZED,
  created_at: "2026-12-01T11:00:00Z",
  payload_json: { email_id: "e1", from_status: from, model: "m", proposal: { target: "none" } },
});

describe("proposalPlan", () => {
  it("plans a pending email with no events", () => {
    expect(proposalPlan(mail, claim, [])).toEqual({
      from: "sent",
      allowed: ["docs_requested", "approved_awaiting_payment", "partial_paid", "paid", "rejected"],
    });
  });
  it("is idempotent at the same status", () => {
    expect(proposalPlan(mail, claim, [ev("sent")])).toBeNull();
  });
  it("re-plans after a status change", () => {
    expect(proposalPlan(mail, { ...claim, handlingEffective: "docs_requested" }, [ev("sent")])?.from).toBe("docs_requested");
  });
  it("skips handled, auto, business replies, closed and unsent claims", () => {
    expect(proposalPlan({ ...mail, handled_at: "x", handled_as: "none" }, claim, [])).toBeNull();
    expect(proposalPlan({ ...mail, handled_as: "auto" }, claim, [])).toBeNull();
    expect(proposalPlan({ ...mail, kind: "business", subject: "RE: תביעה" }, claim, [])).toBeNull();
    expect(proposalPlan(mail, { ...claim, closed: true }, [])).toBeNull();
    expect(proposalPlan(mail, { ...claim, handlingEffective: null }, [])).toBeNull();
  });
  it("plans a forward from the business mailbox", () => {
    expect(proposalPlan({ ...mail, kind: "business", subject: "Fwd: תביעה 1234" }, claim, [])).not.toBeNull();
  });
  it("skips when nothing is proposable from the current status", () => {
    expect(proposalPlan(mail, { ...claim, handlingEffective: "paid" }, [])).toBeNull();
  });
});

function fakeSvc(events: ProposalEvent[], inserts: unknown[]): SupabaseClient {
  const tables: Record<string, unknown> = {
    claims: { id: "c1", handling_status: "sent", checklist_state: {}, claim_type: "own_policy", status: "in_progress" },
    claim_events: events,
  };
  const builder = (t: string) => {
    const data = tables[t] ?? [];
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "in", "order"]) q[m] = () => q;
    q.maybeSingle = async () => ({ data, error: null });
    q.insert = async (row: unknown) => {
      inserts.push(row);
      return { error: null };
    };
    q.then = (res: (v: unknown) => unknown) => res({ data: Array.isArray(data) ? data : [data], error: null });
    return q;
  };
  return { from: builder } as unknown as SupabaseClient;
}

const proposal: EmailProposal = {
  target: "docs_requested", summary: "s", requestedItems: ["דוח שמאי"], paymentAmount: null,
  rejectionReason: null, contentInAttachment: false, sourceLines: [],
};

describe("runEmailProposal", () => {
  const ids = { claimId: "c1", emailId: "e1" };
  beforeEach(() => {
    loadClaimEmails.mockReset();
    loadClaimEmails.mockResolvedValue([mail]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("inserts one proposal event when the flag is on", async () => {
    vi.stubEnv("INSURER_EMAIL_AI", "1");
    const inserts: unknown[] = [];
    const propose = vi.fn().mockResolvedValue(proposal);
    await runEmailProposal(fakeSvc([], inserts), ids, { propose });
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      claim_id: "c1",
      type: EV_EMAIL_ANALYZED,
      payload_json: { email_id: "e1", from_status: "sent", proposal },
    });
    expect(propose.mock.calls[0][0]).toMatchObject({ current: "sent", subject: "תביעה 1234" });
  });
  it("does nothing when the flag is off", async () => {
    vi.stubEnv("INSURER_EMAIL_AI", "");
    expect(insurerEmailAiEnabled()).toBe(false);
    const inserts: unknown[] = [];
    const propose = vi.fn().mockResolvedValue(proposal);
    await runEmailProposal(fakeSvc([], inserts), ids, { propose });
    expect(propose).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });
  it("inserts nothing when the model gives nothing", async () => {
    vi.stubEnv("INSURER_EMAIL_AI", "1");
    const inserts: unknown[] = [];
    await runEmailProposal(fakeSvc([], inserts), ids, { propose: vi.fn().mockResolvedValue(null) });
    expect(inserts).toHaveLength(0);
  });
  it("never throws", async () => {
    vi.stubEnv("INSURER_EMAIL_AI", "1");
    loadClaimEmails.mockRejectedValue(new Error("db down"));
    await expect(runEmailProposal(fakeSvc([], []), ids, { propose: vi.fn() })).resolves.toBeUndefined();
  });
});
