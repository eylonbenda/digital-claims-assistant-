import { describe, expect, it } from "vitest";
import {
  EV_EMAIL_ANALYZED,
  amountInBody,
  parseProposal,
  proposalsForClaim,
  showableProposal,
  staleEmailIds,
  type EmailProposal,
  type ProposalEmail,
  type ProposalEvent,
} from "./proposal";

const raw = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    target: "docs_requested",
    summary_he: "המבטחת מבקשת דוח שמאי",
    requested_items: ["דוח שמאי"],
    payment_amount: 0,
    rejection_reason: "",
    content_in_attachment: false,
    source_lines: ["נא להעביר דוח שמאי"],
    ...o,
  });

describe("amountInBody", () => {
  it("matches Israeli formats", () => {
    expect(amountInBody(12500, "סכום של 12,500 ₪ הועבר")).toBe(true);
    expect(amountInBody(12500.5, "₪12,500.50")).toBe(true);
    expect(amountInBody(12500, '12500 ש"ח')).toBe(true);
    expect(amountInBody(12500, "12 500")).toBe(true);
  });
  it("rejects a different figure and substrings", () => {
    expect(amountInBody(12500, "12,000 ₪")).toBe(false);
    expect(amountInBody(500, "תיק 2500")).toBe(false);
  });
});

describe("parseProposal", () => {
  const all = ["docs_requested", "approved_awaiting_payment", "partial_paid", "paid", "rejected"] as const;
  const ctx = (body: string, allowed: readonly string[] = all) => ({ body, allowed: [...allowed] as never });

  it("amount not in body is dropped", () => {
    const p = parseProposal(raw({ target: "paid", payment_amount: 50000 }), ctx("שולם לכם 12,500 ₪"));
    expect(p?.target).toBe("paid");
    expect(p?.paymentAmount).toBeNull();
  });
  it("keeps an amount the body states", () => {
    const p = parseProposal(raw({ target: "paid", payment_amount: 12500 }), ctx("שולם לכם 12,500 ₪"));
    expect(p?.paymentAmount).toBe(12500);
  });
  it("illegal target becomes unclear with fields cleared", () => {
    const p = parseProposal(raw({ target: "paid", payment_amount: 100 }), ctx("שולם 100", ["docs_requested"]));
    expect(p?.target).toBe("unclear");
    expect(p?.paymentAmount).toBeNull();
    expect(p?.requestedItems).toEqual([]);
  });
  it("appeal is never proposed", () => {
    expect(parseProposal(raw({ target: "appeal" }), ctx("x", ["appeal", "legal"]))?.target).toBe("unclear");
  });
  it("fields not belonging to the target are dropped", () => {
    const p = parseProposal(raw({ payment_amount: 100 }), ctx("נא להעביר דוח שמאי 100"));
    expect(p?.paymentAmount).toBeNull();
    expect(p?.requestedItems).toEqual(["דוח שמאי"]);
  });
  it("rejection reason only on rejected", () => {
    const p = parseProposal(raw({ target: "rejected", rejection_reason: "אין כיסוי", requested_items: ["x"] }), ctx("x"));
    expect(p?.rejectionReason).toBe("אין כיסוי");
    expect(p?.requestedItems).toEqual([]);
  });
  it("strings are clipped", () => {
    expect(parseProposal(raw({ summary_he: "א".repeat(500) }), ctx("x"))?.summary.length).toBe(200);
  });
  it("invalid JSON → null", () => {
    expect(parseProposal("not json", ctx("x"))).toBeNull();
  });
  it("none and unclear pass through with empty fields", () => {
    for (const t of ["none", "unclear"]) {
      const p = parseProposal(raw({ target: t }), ctx("x"));
      expect(p?.target).toBe(t);
      expect(p?.requestedItems).toEqual([]);
    }
  });
});

const proposal = (target: EmailProposal["target"]): EmailProposal => ({
  target,
  summary: "s",
  requestedItems: [],
  paymentAmount: null,
  rejectionReason: null,
  contentInAttachment: false,
  sourceLines: [],
});
const ev = (emailId: string, from: string, target: EmailProposal["target"], at: string): ProposalEvent => ({
  type: EV_EMAIL_ANALYZED,
  created_at: at,
  payload_json: { email_id: emailId, from_status: from, model: "m", proposal: proposal(target) },
});
const email = (o: Partial<ProposalEmail> = {}): ProposalEmail => ({
  id: "e1",
  direction: "inbound",
  handled_at: null,
  handled_as: null,
  kind: "insurer",
  match_method: "subject_id",
  subject: "תביעה",
  ...o,
});
const open = { handlingEffective: "sent" as const, closed: false };

describe("showableProposal", () => {
  it("newest event for this email at the current status wins", () => {
    const events = [ev("e1", "sent", "paid", "2026-12-01T10:00:00Z"), ev("e1", "sent", "rejected", "2026-12-02T10:00:00Z")];
    expect(showableProposal(events, email(), open)?.target).toBe("rejected");
  });
  it("different from_status → null", () => {
    expect(showableProposal([ev("e1", "docs_requested", "paid", "2026-12-01T10:00:00Z")], email(), open)).toBeNull();
  });
  it("handled email shows nothing", () => {
    expect(showableProposal([ev("e1", "sent", "paid", "t")], email({ handled_at: "2026-12-02" }), open)).toBeNull();
  });
  it("closed claim → null", () => {
    expect(showableProposal([ev("e1", "sent", "paid", "t")], email(), { ...open, closed: true })).toBeNull();
  });
  it("target no longer legal from the current status → null", () => {
    const claim = { handlingEffective: "paid" as const, closed: false };
    expect(showableProposal([ev("e1", "paid", "rejected", "t")], email(), claim)).toBeNull();
  });
  it("none/unclear are showable", () => {
    expect(showableProposal([ev("e1", "sent", "none", "t")], email(), open)?.target).toBe("none");
    expect(showableProposal([ev("e1", "sent", "unclear", "t")], email(), open)?.target).toBe("unclear");
  });
  it("ignores other emails' events and malformed payloads", () => {
    const events: ProposalEvent[] = [ev("e2", "sent", "paid", "t"), { type: EV_EMAIL_ANALYZED, created_at: "t", payload_json: "x" }];
    expect(showableProposal(events, email(), open)).toBeNull();
  });
});

describe("staleEmailIds", () => {
  it("returns pending emails analyzed only at another status", () => {
    const events = [ev("e1", "sent", "docs_requested", "t"), ev("e2", "docs_requested", "paid", "t"), ev("e3", "sent", "none", "t")];
    const emails = [email({ id: "e1" }), email({ id: "e2" }), email({ id: "e3", handled_at: "x" }), email({ id: "e4" })];
    expect(staleEmailIds(events, emails, { handlingEffective: "docs_requested", closed: false })).toEqual(["e1"]);
  });
});

describe("proposalsForClaim", () => {
  const events = [ev("e1", "sent", "paid", "t"), ev("e2", "docs_requested", "paid", "t")];
  const emails = [email(), email({ id: "e2" })];
  it("flag on: showable proposals and the stale ids", () => {
    const r = proposalsForClaim(events, emails, open, true);
    expect(Object.keys(r.proposals)).toEqual(["e1"]);
    expect(r.stale).toEqual(["e2"]);
  });
  it("flag off is a kill switch: nothing shows, nothing re-runs", () => {
    expect(proposalsForClaim(events, emails, open, false)).toEqual({ proposals: {}, stale: [] });
  });
});
