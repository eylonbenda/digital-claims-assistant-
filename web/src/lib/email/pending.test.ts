import { describe, expect, test } from "vitest";
import {
  HANDLED_AUTO, emailTargets, canUnassign, isAutoEmail, isBusinessReply, isForwardSubject, isPendingEmail, noteHeadline, prefillNote,
  requestText,
} from "./pending";

// The shape of a real insurer reply: greeting, request, signature, quoted original.
const INSURER_REPLY = [
  "שלום רב",
  "",
  "נפתחה תביעת הסדר מס 1234567",
  "טרם אושרה עד קבלת חוסרים+רשיון רכב בתוקף",
  "",
  "",
  "",
  "בברכה,",
  "דנה כהן | מוקד שירות לקוחות",
  "טלפון: 1234*, פקס: 03-0000000",
  "",
  "------------------- Original Message -------------------",
  "מ: מוסך לדוגמה (OpenTik) ( garage@in.example.com )",
  "נושא: הודעה על תאונה — רכב 12345678",
  "",
  "שלום רב, מצורפת הודעה על תאונה",
].join("\r\n");

describe("requestText", () => {
  test("keeps only the request: no greeting, signature or quoted original", () => {
    expect(requestText(INSURER_REPLY)).toBe("נפתחה תביעת הסדר מס 1234567\nטרם אושרה עד קבלת חוסרים+רשיון רכב בתוקף");
  });

  test("a body that is only a greeting stays as it is", () => {
    expect(requestText("שלום רב,")).toBe("שלום רב,");
  });

  test("a sign-off on the first line is not a signature cut", () => {
    expect(requestText("תודה\nנא לשלוח דוח שמאי")).toBe("תודה\nנא לשלוח דוח שמאי");
  });

  test("a sentence that starts with תודה is kept", () => {
    expect(requestText("נא לשלוח רישיון\nתודה על הסבלנות, חסר גם דוח שמאי")).toBe(
      "נא לשלוח רישיון\nתודה על הסבלנות, חסר גם דוח שמאי",
    );
  });
});

describe("noteHeadline", () => {
  test("a whole stored email becomes one short line", () => {
    expect(noteHeadline(INSURER_REPLY)).toBe("נפתחה תביעת הסדר מס 1234567 · טרם אושרה עד קבלת חוסרים+רשיון רכב בתוקף");
  });

  test("clips at the limit", () => {
    const out = noteHeadline("א".repeat(200), 140)!;
    expect(out).toHaveLength(141);
    expect(out.endsWith("…")).toBe(true);
  });

  test("empty → null", () => {
    expect(noteHeadline(null)).toBeNull();
    expect(noteHeadline("   ")).toBeNull();
  });
});

const inbound = { direction: "inbound" as const, handled_at: null };
const sentClaim = { handlingEffective: "sent" as const, closed: false };

describe("isPendingEmail", () => {
  test("an unhandled inbound email on a sent claim is pending", () => {
    expect(isPendingEmail(inbound, sentClaim)).toBe(true);
  });

  test("outbound mail is never pending", () => {
    expect(isPendingEmail({ direction: "outbound", handled_at: null }, sentClaim)).toBe(false);
  });

  test("a handled email is not pending", () => {
    expect(isPendingEmail({ ...inbound, handled_at: "2026-11-22T10:00:00Z" }, sentClaim)).toBe(false);
  });

  test("mail on a claim that was never sent is not pending", () => {
    expect(isPendingEmail(inbound, { handlingEffective: null, closed: false })).toBe(false);
  });

  test("mail on a closed claim is not pending", () => {
    expect(isPendingEmail(inbound, { handlingEffective: "paid", closed: true })).toBe(false);
  });
});

describe("emailTargets", () => {
  test("from sent: every insurer answer", () => {
    expect(emailTargets("sent")).toEqual([
      "docs_requested", "approved_awaiting_payment", "partial_paid", "paid", "rejected",
    ]);
  });

  test("from docs_requested: 'sent' is the business's move and is left out", () => {
    expect(emailTargets("docs_requested")).not.toContain("sent");
    expect(emailTargets("docs_requested")).toContain("rejected");
  });

  test("nothing before the claim is sent, nothing after full payment", () => {
    expect(emailTargets(null)).toEqual([]);
    expect(emailTargets("paid")).toEqual([]);
  });
});

describe("prefillNote", () => {
  test("drops the greeting and collapses blank runs", () => {
    expect(prefillNote("  שלום,\r\n\r\n\r\n\r\nנא לשלוח דוח שמאי\r\n\r\n\r\n\r\nוגם רישיון  ")).toBe(
      "נא לשלוח דוח שמאי\n\nוגם רישיון",
    );
  });

  test("leaves out the signature and the quoted original", () => {
    expect(prefillNote(INSURER_REPLY)).toBe("נפתחה תביעת הסדר מס 1234567\nטרם אושרה עד קבלת חוסרים+רשיון רכב בתוקף");
  });

  test("cuts a long body at the limit (300 by default) with an ellipsis", () => {
    const out = prefillNote("א".repeat(700));
    expect(out).toHaveLength(301);
    expect(out.endsWith("…")).toBe(true);
  });

  test("no body → empty", () => {
    expect(prefillNote(null)).toBe("");
  });
});

describe("canUnassign", () => {
  test("lets an inbound email go back to the inbox while no status was set from it", () => {
    expect(canUnassign({ direction: "inbound", handled_as: null })).toBe(true);
    expect(canUnassign({ direction: "inbound", handled_as: "none" })).toBe(true);
  });

  test("keeps an email the status was set from, and anything we sent", () => {
    expect(canUnassign({ direction: "inbound", handled_as: "in_review" })).toBe(false);
    expect(canUnassign({ direction: "outbound", handled_as: null })).toBe(false);
  });

  test("an email the clerk replied to from the claim can still go back to the inbox", () => {
    expect(canUnassign({ direction: "inbound", handled_as: "replied" })).toBe(true);
  });
});

describe("isPendingEmail — replied", () => {
  test("an email already answered from the claim is not pending", () => {
    expect(isPendingEmail({ ...inbound, handled_at: "2026-11-30T09:00:00Z", handled_as: "replied" }, sentClaim)).toBe(false);
  });
});

describe("isAutoEmail", () => {
  test("an email stored as an automatic reply, or filed as an insurer auto-ack, is automatic", () => {
    expect(isAutoEmail({ direction: "inbound", handled_as: HANDLED_AUTO })).toBe(true);
    expect(isAutoEmail({ direction: "inbound", handled_as: null, match_method: "auto_ack" })).toBe(true);
  });

  test("anything we sent, and ordinary replies, are not", () => {
    expect(isAutoEmail({ direction: "outbound", handled_as: null, match_method: "auto_ack" })).toBe(false);
    expect(isAutoEmail({ direction: "inbound", handled_as: null, match_method: "subject_id" })).toBe(false);
  });

  test("an auto-ack stored before auto-detection existed is not pending", () => {
    expect(isPendingEmail({ ...inbound, handled_as: null, match_method: "auto_ack" }, sentClaim)).toBe(false);
  });

  test("an automatic reply can still go back to the inbox", () => {
    expect(canUnassign({ direction: "inbound", handled_as: HANDLED_AUTO })).toBe(true);
  });
});

describe("isAutoEmail — review fix", () => {
  test("an auto-ack the clerk set a status from is a decided email, not an automatic one", () => {
    expect(isAutoEmail({ direction: "inbound", handled_as: "docs_requested", match_method: "auto_ack" })).toBe(false);
    expect(isAutoEmail({ direction: "inbound", handled_as: "none", match_method: "auto_ack" })).toBe(true);
  });
});

describe("isBusinessReply", () => {
  const open = { handlingEffective: "sent" as const, closed: false };
  const biz = (subject: string) => ({ direction: "inbound" as const, kind: "business" as const, subject, handled_at: null });

  test("the clerk answering our copy, or the insurer, is the business's own move", () => {
    const reply = biz("[OpenTik] RE:[זהירות מייל חיצוני] : הודעה על תאונה — רכב 12345678");
    expect(isBusinessReply(reply)).toBe(true);
    expect(isPendingEmail(reply, open)).toBe(false);
    expect(isBusinessReply(biz("RE: תביעה"))).toBe(true);
  });

  test("a forward from the business mailbox still carries the insurer's answer", () => {
    for (const s of ["FW: תביעה", "Fwd: תביעה", "הועבר: תביעה", "[זהירות מייל חיצוני] : FW: תביעה"]) {
      expect(isForwardSubject(s)).toBe(true);
      expect(isPendingEmail(biz(s), open)).toBe(true);
    }
  });

  test("insurer mail is never a business reply", () => {
    expect(isBusinessReply({ direction: "inbound", kind: "insurer", subject: "RE: x" })).toBe(false);
    expect(isBusinessReply({ direction: "outbound", kind: "business", subject: "x" })).toBe(false);
  });
});
