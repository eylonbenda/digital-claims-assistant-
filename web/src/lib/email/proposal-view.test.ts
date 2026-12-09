import { describe, expect, it } from "vitest";
import type { EmailProposal } from "./proposal";
import { dialogPrefill, dialogStart, isEdited, stripView } from "./proposal-view";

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

describe("stripView source lines", () => {
  it("carries the body lines the proposal relies on", () => {
    const v = stripView(p({ target: "paid", paymentAmount: 100, sourceLines: ["הועבר תשלום 100 ₪"] }), noEvidence, true);
    expect(v).toMatchObject({ kind: "propose", sourceLines: ["הועבר תשלום 100 ₪"] });
  });
});

describe("isEdited amounts", () => {
  const pre = { target: "paid" as const, note: "", paidTotal: "17500", payment: 2500 };
  it("the same amount with a thousands separator is not an edit", () => {
    expect(isEdited(pre, { target: "paid", note: "", paidTotal: "17,500" })).toBe(false);
  });
  it("a different amount is an edit", () => {
    expect(isEdited(pre, { target: "paid", note: "", paidTotal: "18000" })).toBe(true);
  });
});

describe("dialogStart", () => {
  const body = "נא להעביר דוח שמאי.";
  it("opened from a proposal: its note and paid total", () => {
    const pf = dialogPrefill(p({ requestedItems: ["דוח שמאי"] }), null);
    expect(dialogStart({ target: "docs_requested", prefill: pf }, "docs_requested", body, null)).toEqual({
      fromProposal: true,
      note: "• דוח שמאי",
      paidAmount: "",
    });
  });
  it("partial_paid proposal with no amount starts from what was paid so far", () => {
    const pf = dialogPrefill(p({ target: "partial_paid" }), 3000);
    expect(dialogStart({ target: "partial_paid", prefill: pf }, "partial_paid", body, 3000).paidAmount).toBe("3000");
  });
  it("an untouched submit of that dialog is not an edit", () => {
    const proposal = { target: "partial_paid" as const, prefill: dialogPrefill(p({ target: "partial_paid" }), 3000) };
    const start = dialogStart(proposal, "partial_paid", body, 3000);
    expect(
      isEdited(
        { ...proposal.prefill, target: proposal.target, note: start.note, paidTotal: start.paidAmount },
        { target: "partial_paid", note: start.note, paidTotal: start.paidAmount },
      ),
    ).toBe(false);
  });
  it("a plain button keeps today's behaviour", () => {
    expect(dialogStart(undefined, "docs_requested", body, null)).toMatchObject({ fromProposal: false, note: body });
  });
});
