import { describe, expect, test } from "vitest";
import { insurerLastContact, nudgeBody, nudgeHeadline, nudgeState, type NudgeEmail } from "./nudge";

const NOW = new Date("2026-12-21T10:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

const out = (at: string): NudgeEmail => ({
  direction: "outbound", kind: "business", delivery_failed: false, received_at: at, handled_as: null, match_method: null,
});
const insurer = (at: string, extra: Partial<NudgeEmail> = {}): NudgeEmail => ({
  direction: "inbound", kind: "insurer", delivery_failed: false, received_at: at, handled_as: null, match_method: "subject_id", ...extra,
});

const base = { status: "sent" as const, closed: false, emails: [] as NudgeEmail[], sentAt: daysAgo(10), nudgedAts: [] as string[], now: NOW };

describe("nudgeState", () => {
  test("due once a week has passed since the claim went out with no word", () => {
    expect(nudgeState(base)).toEqual({ daysSilent: 10, daysSinceSent: 10, sentAt: base.sentAt, nudgesSoFar: 0 });
  });

  test("not due before a week", () => {
    expect(nudgeState({ ...base, sentAt: daysAgo(6) })).toBeNull();
  });

  test("only where the next move is the insurer's", () => {
    for (const status of ["docs_requested", "partial_paid", "rejected", "legal", "paid"] as const) {
      expect(nudgeState({ ...base, status })).toBeNull();
    }
    expect(nudgeState({ ...base, status: null })).toBeNull();
    expect(nudgeState({ ...base, closed: true })).toBeNull();
    expect(nudgeState({ ...base, status: "approved_awaiting_payment" })).not.toBeNull();
    expect(nudgeState({ ...base, status: "appeal" })).not.toBeNull();
  });

  test("a recent insurer email resets the clock", () => {
    expect(nudgeState({ ...base, emails: [insurer(daysAgo(3))] })).toBeNull();
  });

  test("an insurer auto-reply does not count as an answer", () => {
    const ack = insurer(daysAgo(3), { handled_as: "auto" });
    expect(nudgeState({ ...base, emails: [ack] })?.daysSilent).toBe(10);
  });

  test("a recent email of ours resets the clock too", () => {
    expect(nudgeState({ ...base, emails: [out(daysAgo(2))] })).toBeNull();
  });

  test("a bounced email of ours does not", () => {
    const bounced = { ...out(daysAgo(2)), delivery_failed: true };
    expect(nudgeState({ ...base, emails: [bounced] })?.daysSilent).toBe(10);
  });

  test("counts reminders since the insurer last wrote", () => {
    const state = nudgeState({
      ...base,
      sentAt: daysAgo(40),
      emails: [insurer(daysAgo(30)), out(daysAgo(20)), out(daysAgo(10))],
      nudgedAts: [daysAgo(35), daysAgo(20), daysAgo(10)],
    });
    expect(state).toMatchObject({ daysSilent: 10, daysSinceSent: 40, nudgesSoFar: 2 });
  });

  test("falls back to the first email we sent when the send date is unknown", () => {
    const state = nudgeState({ ...base, sentAt: null, emails: [out(daysAgo(12))] });
    expect(state).toMatchObject({ daysSilent: 12, daysSinceSent: 12 });
  });

  test("nothing to count from: no reminder", () => {
    expect(nudgeState({ ...base, sentAt: null })).toBeNull();
  });

  test("a phone call restarts the wait", () => {
    expect(nudgeState({ ...base, touchedAts: [daysAgo(2)] })).toBeNull();
    expect(nudgeState({ ...base, touchedAts: [daysAgo(8)] })?.daysSilent).toBe(8);
  });

  test("a status change is contact, and the fallback when no send was recorded", () => {
    expect(nudgeState({ ...base, sentAt: daysAgo(40), statusChangedAt: daysAgo(3) })).toBeNull();
    const s = nudgeState({ ...base, sentAt: null, statusChangedAt: daysAgo(20) });
    // the text must not claim a send date
    expect(s).toMatchObject({ daysSilent: 20, sentAt: null, daysSinceSent: null });
  });
});

describe("insurerLastContact", () => {
  test("the latest signal, whatever the status", () => {
    expect(insurerLastContact({ ...base, status: "rejected", closed: true })).toBe(base.sentAt);
    expect(insurerLastContact({ ...base, emails: [insurer(daysAgo(4))], touchedAts: [daysAgo(6)] })).toBe(daysAgo(4));
    expect(insurerLastContact({ ...base, emails: [out(daysAgo(5))], statusChangedAt: daysAgo(1) })).toBe(daysAgo(1));
    expect(insurerLastContact({ ...base, sentAt: null })).toBeNull();
  });
});

describe("nudgeBody", () => {
  const state = { daysSilent: 8, daysSinceSent: 8, sentAt: "2026-12-12T21:30:00Z", nudgesSoFar: 0 };

  test("first reminder names the send date (Israeli day) and the insurer's claim number", () => {
    const body = nudgeBody({ status: "sent", state, insurerClaimNumber: " 1105698 ", businessName: "מוסך דוגמה" });
    expect(body).toContain("שהגשנו אליכם ביום 12/12/2026");
    expect(body).toContain("(מס' התביעה אצלכם: 1105698)");
    expect(body).not.toContain("פנייה חוזרת");
    expect(body).not.toContain("30 יום");
    expect(body.endsWith("בברכה,\nמוסך דוגמה")).toBe(true);
  });

  test("a late-evening Israeli send is dated by the Israeli calendar", () => {
    const body = nudgeBody({ status: "sent", state: { ...state, sentAt: "2026-12-12T23:30:00Z" }, insurerClaimNumber: null, businessName: null });
    expect(body).toContain("ביום 13/12/2026");
  });

  test("an unknown send date is never claimed", () => {
    const body = nudgeBody({ status: "sent", state: { ...state, sentAt: null, daysSinceSent: null }, insurerClaimNumber: null, businessName: null });
    expect(body).not.toContain("ביום");
    expect(body).not.toContain("חלפו");
  });

  test("a later reminder says so", () => {
    const body = nudgeBody({ status: "sent", state: { ...state, nudgesSoFar: 1 }, insurerClaimNumber: null, businessName: null });
    expect(body).toContain("פנייה חוזרת");
    expect(body).not.toContain("מס' התביעה");
  });

  test("after 30 days it asks for the decision the insurer owes", () => {
    const body = nudgeBody({ status: "sent", state: { ...state, daysSinceSent: 33 }, insurerClaimNumber: null, businessName: null });
    expect(body).toContain("חלפו 33 ימים מאז הגשת התביעה");
    expect(body).toContain("תוך 30 יום");
  });

  test("approved claims chase the payment, appeals chase the answer", () => {
    expect(nudgeBody({ status: "approved_awaiting_payment", state, insurerClaimNumber: null, businessName: null }))
      .toContain("טרם התקבל התשלום");
    expect(nudgeBody({ status: "appeal", state, insurerClaimNumber: null, businessName: null }))
      .toContain("בהמשך לערעור");
  });
});

describe("nudgeHeadline", () => {
  test("days, and reminders already sent", () => {
    expect(nudgeHeadline({ daysSilent: 9, daysSinceSent: 9, sentAt: null, nudgesSoFar: 0 })).toBe("אין תשובה מהמבטחת כבר 9 ימים");
    expect(nudgeHeadline({ daysSilent: 7, daysSinceSent: 20, sentAt: null, nudgesSoFar: 1 }))
      .toBe("אין תשובה מהמבטחת כבר 7 ימים, גם אחרי תזכורת אחת");
  });
});
