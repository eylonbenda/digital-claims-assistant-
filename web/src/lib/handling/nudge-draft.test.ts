import { describe, expect, test } from "vitest";
import type { EmailRow } from "@/lib/email/load";
import { buildNudgeDraft, type NudgeEvent } from "./nudge-draft";

const NOW = new Date("2026-12-21T10:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const CLAIM = "abcd1234-0000-0000-0000-000000000000";

const mail = (at: string, extra: Partial<EmailRow>): EmailRow => ({
  id: `mail-${at}`, kind: "insurer", direction: "inbound", delivery_failed: false,
  from_addr: "claims@insurer.example", to_addrs: [], cc_addrs: [], subject: "תביעה", text_body: null,
  received_at: at, attachments_dropped: false, match_method: "subject_id", handled_at: null, handled_as: null,
  forward_status: null, message_id: null, reply_to: null, references: null, attachments: [], ...extra,
});
const out = (at: string, to: string, extra: Partial<EmailRow> = {}) =>
  mail(at, { direction: "outbound", kind: "business", from_addr: "garage@mail.example", to_addrs: [to], ...extra });

const event = (type: string, at: string, payload: unknown = null, claim_id = CLAIM): NudgeEvent => ({
  claim_id, type, created_at: at, payload_json: payload,
});
const confirmed = (at: string, recipient: string) => event("submission_confirmed", at, { recipient });

const base = {
  claimId: CLAIM, claimType: "own_policy" as const, status: "sent" as const, closed: false,
  checklistState: {}, statusChangedAt: null, emails: [] as EmailRow[],
  events: [confirmed(daysAgo(20), "Sent@Insurer.example")], insurerClaimNumber: null,
  businessName: "מוסך דוגמה", now: NOW,
};

describe("buildNudgeDraft", () => {
  test("replies into the insurer's newest non-auto email", () => {
    const draft = buildNudgeDraft({
      ...base,
      insurerClaimNumber: "1105698",
      emails: [
        mail(daysAgo(18), { id: "older" }),
        mail(daysAgo(12), { id: "newest", reply_to: "Handler@insurer.example" }),
        mail(daysAgo(9), { id: "ack", handled_as: "auto" }),
      ],
    });
    expect(draft?.replyTo).toEqual({
      emailId: "newest", to: "handler@insurer.example", subject: "RE: תביעה — abcd1234",
    });
    expect(draft?.recipient).toBeNull();
    expect(draft?.headline).toBe("אין תשובה מהמבטחת כבר 12 ימים");
    expect(draft?.body).toContain("1105698");
    expect(draft?.body.endsWith("מוסך דוגמה")).toBe(true);
  });

  test("with no insurer mail, goes to the last delivered outbound address", () => {
    const draft = buildNudgeDraft({
      ...base,
      emails: [
        out(daysAgo(15), "Old@insurer.example"),
        out(daysAgo(10), "Adjuster <Last@insurer.example>"),
        out(daysAgo(9), "bounced@insurer.example", { delivery_failed: true }),
      ],
    });
    expect(draft).toMatchObject({ replyTo: null, recipient: "last@insurer.example" });
  });

  test("else to the newest confirmed submission's recipient", () => {
    const draft = buildNudgeDraft({
      ...base,
      events: [confirmed(daysAgo(10), "New@insurer.example"), confirmed(daysAgo(30), "old@insurer.example")],
    });
    expect(draft).toMatchObject({ replyTo: null, recipient: "new@insurer.example" });
  });

  test("null when there is no address to send to", () => {
    expect(buildNudgeDraft({ ...base, events: [], statusChangedAt: daysAgo(20) })).toBeNull();
  });

  test("with no default address, takes the first address on the claim", () => {
    const draft = buildNudgeDraft({
      ...base,
      events: [event("submission_confirmed", daysAgo(20))],
      emails: [mail(daysAgo(19), { from_addr: "Ack@Insurer.example", handled_as: "auto" })],
    });
    expect(draft).toMatchObject({ replyTo: null, recipient: "ack@insurer.example" });
  });

  test("null for a closed claim or one not sent", () => {
    expect(buildNudgeDraft({ ...base, closed: true })).toBeNull();
    expect(buildNudgeDraft({ ...base, status: null })).toBeNull();
  });

  test("null when the emails or the events could not be read", () => {
    expect(buildNudgeDraft({ ...base, emails: null })).toBeNull();
    expect(buildNudgeDraft({ ...base, events: null, statusChangedAt: daysAgo(20), emails: [mail(daysAgo(12), {})] })).toBeNull();
  });

  test("null for a settlement claim whose route is approved", () => {
    const settlement = { ...base, claimType: "third_party_settlement" as const };
    expect(buildNudgeDraft(settlement)).not.toBeNull();
    expect(buildNudgeDraft({ ...settlement, checklistState: { route_approved: true } })).toBeNull();
  });

  test("an approved settlement still unpaid gets its reminder", () => {
    const draft = buildNudgeDraft({
      ...base,
      claimType: "third_party_settlement",
      status: "approved_awaiting_payment",
      checklistState: { route_approved: true },
      events: [confirmed(daysAgo(40), "sent@insurer.example")],
    });
    expect(draft).toMatchObject({ recipient: "sent@insurer.example" });
    expect(draft?.body).toContain("טרם התקבל התשלום");
  });

  test("a handled insurer call two days ago restarts the wait", () => {
    const call = (claim_id: string) =>
      event("assistant_action", daysAgo(2), { kind: "insurer_silent", party: "insurer", how: "handled" }, claim_id);
    expect(buildNudgeDraft({ ...base, events: [...base.events, call(CLAIM)] })).toBeNull();
    expect(buildNudgeDraft({ ...base, events: [...base.events, call("another-claim")] })).not.toBeNull();
  });

  test("a recent status change restarts the wait too", () => {
    expect(buildNudgeDraft({ ...base, statusChangedAt: daysAgo(3) })).toBeNull();
  });

  test("counts the reminders already sent", () => {
    const draft = buildNudgeDraft({ ...base, events: [...base.events, event("insurer_nudged", daysAgo(8))] });
    expect(draft?.headline).toBe("אין תשובה מהמבטחת כבר 20 ימים, גם אחרי תזכורת אחת");
  });
});
