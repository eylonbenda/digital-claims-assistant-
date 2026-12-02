import { describe, expect, it } from "vitest";
import type { EmailProposal } from "./proposal";
import { dialogPrefill, isEdited, stripView } from "./proposal-view";

const p = (o: Partial<EmailProposal>): EmailProposal => ({
  target: "docs_requested",
  summary: "סיכום",
  requestedItems: [],
  paymentAmount: null,
  rejectionReason: null,
  contentInAttachment: false,
  sourceLines: [],
  ...o,
});
const noEvidence = { payment_notice: false, rejection_letter: false };

describe("dialogPrefill", () => {
  it("docs_requested → bullet note", () => {
    expect(dialogPrefill(p({ requestedItems: ["דוח שמאי", "רישיון"] }), null).note).toBe("• דוח שמאי\n• רישיון");
  });
  it("partial_paid adds this payment to what was paid so far", () => {
    expect(dialogPrefill(p({ target: "partial_paid", paymentAmount: 2000 }), 3000)).toMatchObject({
      paidTotal: "5000",
      payment: 2000,
    });
  });
  it("paid with nothing paid before", () => {
    expect(dialogPrefill(p({ target: "paid", paymentAmount: 12500 }), null).paidTotal).toBe("12500");
  });
  it("no amount → no paid total", () => {
    expect(dialogPrefill(p({ target: "paid" }), 3000)).toMatchObject({ paidTotal: "", payment: null });
  });
  it("rejected → reason as the note", () => {
    expect(dialogPrefill(p({ target: "rejected", rejectionReason: "אין כיסוי" }), null).note).toBe("אין כיסוי");
  });
});

describe("stripView", () => {
  it("paid with no evidence and no attachment warns", () => {
    const v = stripView(p({ target: "paid", paymentAmount: 100 }), noEvidence, false);
    expect(v).toMatchObject({ kind: "propose", target: "paid", needsEvidence: "payment_notice", payment: 100 });
  });
  it("an attachment can be the evidence", () => {
    expect(stripView(p({ target: "rejected" }), noEvidence, true)).toMatchObject({ needsEvidence: null });
  });
  it("evidence already on the claim", () => {
    expect(stripView(p({ target: "paid" }), { ...noEvidence, payment_notice: true }, false)).toMatchObject({
      needsEvidence: null,
    });
  });
  it("content in an attachment wins over the target", () => {
    expect(stripView(p({ target: "paid", contentInAttachment: true }), noEvidence, true)).toEqual({ kind: "attachment" });
  });
  it("none and unclear", () => {
    expect(stripView(p({ target: "none" }), noEvidence, false)).toEqual({ kind: "none" });
    expect(stripView(p({ target: "unclear" }), noEvidence, false)).toEqual({ kind: "unclear" });
  });
});

describe("isEdited", () => {
  const pre = { target: "docs_requested" as const, note: "• דוח", paidTotal: "", payment: null };
  it("identical → false", () => {
    expect(isEdited(pre, { target: "docs_requested", note: "• דוח", paidTotal: "" })).toBe(false);
  });
  it("note changed → true", () => {
    expect(isEdited(pre, { target: "docs_requested", note: "• דוח שמאי", paidTotal: "" })).toBe(true);
  });
  it("different target → true", () => {
    expect(isEdited(pre, { target: "approved_awaiting_payment", note: "• דוח", paidTotal: "" })).toBe(true);
  });
  it("whitespace-only differences are not edits", () => {
    expect(isEdited(pre, { target: "docs_requested", note: "• דוח  \n", paidTotal: "" })).toBe(false);
  });
});
