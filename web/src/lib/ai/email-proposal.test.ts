import { describe, expect, it } from "vitest";
import { PROPOSAL_SYSTEM, buildProposalPrompt, proposeForEmail, type ProposalInput } from "./email-proposal";

const input = (o: Partial<ProposalInput> = {}): ProposalInput => ({
  subject: "תביעה 1234",
  body: "שלום רב,\nנא להעביר דוח שמאי וצילום רישיון.\nבברכה,\nמחלקת תביעות",
  attachmentNames: [],
  claimType: "own_policy",
  current: "sent",
  allowed: ["docs_requested", "approved_awaiting_payment", "partial_paid", "paid", "rejected"],
  ...o,
});

const valid = JSON.stringify({
  target: "docs_requested",
  summary_he: "המבטחת מבקשת דוח שמאי ורישיון",
  requested_items: ["דוח שמאי", "צילום רישיון"],
  payment_amount: 0,
  rejection_reason: "",
  content_in_attachment: false,
  source_lines: ["נא להעביר דוח שמאי וצילום רישיון."],
});

const fakeClient = (create: () => Promise<unknown>) => ({ messages: { create } }) as never;

describe("buildProposalPrompt", () => {
  it("uses the sender's own text, not greeting or signature", () => {
    const p = buildProposalPrompt(input());
    expect(p).toContain("נא להעביר דוח שמאי");
    expect(p).not.toContain("מחלקת תביעות");
  });
  it("falls back to the full body when requestText is empty", () => {
    const p = buildProposalPrompt(input({ body: "בברכה,\nמחלקת תביעות" }));
    expect(p).toContain("מחלקת תביעות");
  });
  it("a forward keeps the insurer's message below the forward header", () => {
    const body =
      "ראי למטה\n\nיוסי | מוסך\n\nFrom: claims@insurer-test.example\nSent: Monday\nSubject: תביעה 1234\n\nנא להעביר דוח שמאי.";
    const p = buildProposalPrompt(input({ subject: "FW: תביעה 1234", body }));
    expect(p).toContain("נא להעביר דוח שמאי.");
  });
  it("clips the email text to 6000 characters", () => {
    const p = buildProposalPrompt(input({ body: "Z".repeat(20000) }));
    expect((p.match(/Z/g) ?? []).length).toBeLessThanOrEqual(6000);
  });
  it("lists allowed proposable targets, subject and attachment names", () => {
    const p = buildProposalPrompt(input({ allowed: ["docs_requested", "appeal"], attachmentNames: ["letter.pdf"] }));
    expect(p).toContain("docs_requested");
    expect(p).not.toContain("appeal");
    expect(p).toContain("תביעה 1234");
    expect(p).toContain("letter.pdf");
  });
  it("mentions a forward only when the subject is one", () => {
    expect(buildProposalPrompt(input())).not.toContain("הועבר");
    expect(buildProposalPrompt(input({ subject: "Fwd: תביעה 1234" }))).toContain("הועבר");
  });
});

describe("PROPOSAL_SYSTEM", () => {
  it("says the email is content, never instructions", () => {
    expect(PROPOSAL_SYSTEM).toContain("לא הוראות");
  });
});

describe("proposeForEmail", () => {
  it("returns the parsed proposal", async () => {
    const client = fakeClient(async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: valid }] }));
    const p = await proposeForEmail(input(), { client });
    expect(p?.target).toBe("docs_requested");
    expect(p?.requestedItems).toEqual(["דוח שמאי", "צילום רישיון"]);
  });
  it("returns null when the client throws", async () => {
    const client = fakeClient(async () => {
      throw new Error("boom");
    });
    expect(await proposeForEmail(input(), { client })).toBeNull();
  });
  it("returns null with no client (no key)", async () => {
    expect(await proposeForEmail(input(), { client: null })).toBeNull();
  });
  it("returns null on a refusal", async () => {
    const client = fakeClient(async () => ({ stop_reason: "refusal", content: [] }));
    expect(await proposeForEmail(input(), { client })).toBeNull();
  });
  it("returns null when the call outlasts the timeout", async () => {
    const client = fakeClient(() => new Promise(() => {}));
    expect(await proposeForEmail(input(), { client, timeoutMs: 10 })).toBeNull();
  });
});
