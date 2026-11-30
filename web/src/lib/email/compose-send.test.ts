import { describe, expect, it } from "vitest";
import { OUTBOUND_MAX_BYTES } from "./budget";
import { EMAIL_COPY } from "./copy";
import {
  allowedRecipients,
  MAX_BODY_CHARS,
  planClaimEmail,
  replyRecipient,
  replySubject,
  type ReplySource,
} from "./compose-send";
import { SEND_ERROR } from "./send";

const DOMAIN = "in.example.com";
const business = { name: "מוסך הדוגמה", claimsMailbox: "claims@garage.co.il", inboundAlias: "garage" };

const src: ReplySource = {
  id: "e1",
  direction: "inbound",
  kind: "insurer",
  from_addr: "Dana <dana@fnx.co.il>",
  reply_to: "claims@fnx.co.il",
  subject: "[OpenTik] הודעה — 6e7e3dc4",
  message_id: "<m3@fnx.co.il>",
  references: ["<m1@fnx.co.il>", "<m2@garage.co.il>"],
};

const base = {
  business,
  inboundDomain: DOMAIN,
  allowed: new Set(["claims@fnx.co.il", "other@fnx.co.il"]),
  body: "שלום",
  sizes: [100],
  newId: () => "id-1",
};

describe("replySubject", () => {
  it("strips the OpenTik tag and keeps an existing prefix", () => {
    expect(replySubject("[OpenTik] RE:[זהירות מייל חיצוני] : הודעה — 6e7e3dc4")).toBe(
      "RE:[זהירות מייל חיצוני] : הודעה — 6e7e3dc4",
    );
    expect(replySubject("Re: x")).toBe("Re: x");
    expect(replySubject("השב: x")).toBe("השב: x");
  });
  it("trims, and recognises spaced or odd-cased prefixes", () => {
    expect(replySubject("  Re : x")).toBe("Re : x");
    expect(replySubject("  [OpenTik]  x ")).toBe("RE: x");
    expect(replySubject("  x")).toBe("RE: x");
    expect(replySubject("FW: x")).toBe("RE: FW: x");
    expect(replySubject("העבר: x")).toBe("RE: העבר: x");
    expect(replySubject("AW: x")).toBe("AW: x");
  });
  it("adds RE: otherwise", () => {
    expect(replySubject("x")).toBe("RE: x");
  });
});

describe("replyRecipient", () => {
  it("prefers reply_to, falls back to the bare from address", () => {
    expect(replyRecipient(src)).toBe("claims@fnx.co.il");
    expect(replyRecipient({ ...src, reply_to: null })).toBe("dana@fnx.co.il");
  });
});

describe("allowedRecipients", () => {
  it("collects insurer senders, outbound recipients and confirmed ones, lower-cased", () => {
    const set = allowedRecipients(
      [
        { direction: "inbound", kind: "insurer", from_addr: "Dana <Dana@FNX.co.il>", reply_to: "Claims@fnx.co.il", to_addrs: ["x@garage.co.il"] },
        { direction: "inbound", kind: "business", from_addr: "boss@garage.co.il", reply_to: null, to_addrs: [] },
        { direction: "outbound", kind: "insurer", from_addr: "garage@in.example.com", reply_to: null, to_addrs: ["Sub@FNX.co.il"] },
      ],
      ["Confirmed@fnx.co.il"],
    );
    expect([...set].sort()).toEqual(["claims@fnx.co.il", "confirmed@fnx.co.il", "dana@fnx.co.il", "sub@fnx.co.il"]);
  });
});

describe("planClaimEmail", () => {
  it("builds a threaded reply", () => {
    const plan = planClaimEmail({ ...base, mode: { reply: src } });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.to).toBe("claims@fnx.co.il");
    expect(plan.subject).toBe("RE: הודעה — 6e7e3dc4");
    expect(plan.text).toBe("שלום");
    expect(plan.cc).toEqual(["claims@garage.co.il"]);
    expect(plan.replyTo).toBe("garage@in.example.com");
    expect(plan.from).toBe('"מוסך הדוגמה (OpenTik)" <garage@in.example.com>');
    expect(plan.headers["In-Reply-To"]).toBe("<m3@fnx.co.il>");
    expect(plan.headers["References"]).toBe("<m1@fnx.co.il> <m2@garage.co.il> <m3@fnx.co.il>");
    expect(plan.headers["Message-ID"]).toBe("<id-1@in.example.com>");
    expect(plan.messageId).toBe("<id-1@in.example.com>");
    expect(plan.inReplyTo).toBe("<m3@fnx.co.il>");
  });

  it("uses only their message id when there is no chain, and no threading without one", () => {
    const a = planClaimEmail({ ...base, mode: { reply: { ...src, references: null } } });
    if ("error" in a) throw new Error(a.error);
    expect(a.headers["References"]).toBe("<m3@fnx.co.il>");
    const b = planClaimEmail({ ...base, mode: { reply: { ...src, message_id: null } } });
    if ("error" in b) throw new Error(b.error);
    expect(b.headers["In-Reply-To"]).toBeUndefined();
    expect(b.headers["References"]).toBeUndefined();
    expect(b.inReplyTo).toBeNull();
  });

  it("brackets unbracketed ids, never doubles them, and accepts a display-name reply_to", () => {
    const plan = planClaimEmail({
      ...base,
      mode: { reply: { ...src, reply_to: "Claims <claims@fnx.co.il>", message_id: "m3@fnx.co.il", references: ["r1@x", "<r2@x>"] } },
    });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.to).toBe("claims@fnx.co.il");
    expect(plan.headers["In-Reply-To"]).toBe("<m3@fnx.co.il>");
    expect(plan.headers["References"]).toBe("<r1@x> <r2@x> <m3@fnx.co.il>");
  });

  it("caps the References chain: first id plus the last nine, then their message id", () => {
    const refs = Array.from({ length: 15 }, (_, i) => `<r${i}@x>`);
    const plan = planClaimEmail({ ...base, mode: { reply: { ...src, references: refs } } });
    if ("error" in plan) throw new Error(plan.error);
    const ids = plan.headers["References"].split(" ");
    expect(ids).toHaveLength(11);
    expect(ids[0]).toBe("<r0@x>");
    expect(ids[1]).toBe("<r6@x>");
    expect(ids[9]).toBe("<r14@x>");
    expect(ids[10]).toBe("<m3@fnx.co.il>");
  });

  it("refuses a body over the cap", () => {
    const ok = planClaimEmail({ ...base, body: "x".repeat(MAX_BODY_CHARS), mode: { reply: src } });
    expect("error" in ok).toBe(false);
    const big = planClaimEmail({ ...base, body: "x".repeat(MAX_BODY_CHARS + 1), mode: { reply: src } });
    expect(big).toEqual({ error: EMAIL_COPY.bodyTooLong });
  });

  it("builds a new email without threading headers", () => {
    const plan = planClaimEmail({ ...base, mode: { new: { recipient: "Other@fnx.co.il", subject: "נושא חדש" } } });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.to).toBe("other@fnx.co.il");
    expect(plan.subject).toBe("נושא חדש");
    expect(plan.headers["In-Reply-To"]).toBeUndefined();
    expect(plan.headers["References"]).toBeUndefined();
    expect(plan.headers["Message-ID"]).toBe("<id-1@in.example.com>");
    expect(plan.inReplyTo).toBeNull();
  });

  it("refuses", () => {
    const err = (o: object) => (planClaimEmail({ ...base, mode: { reply: src }, ...o }) as { error: string }).error;
    expect(err({ allowed: new Set() })).toBe(EMAIL_COPY.recipientNotOnClaim);
    expect(err({ body: "  \n " })).toBe(EMAIL_COPY.emptyBody);
    expect(err({ sizes: [OUTBOUND_MAX_BYTES + 1] })).toBe(SEND_ERROR.tooLarge);
    expect(err({ business: { ...business, inboundAlias: null } })).toBe(SEND_ERROR.notEnabled);
    expect(err({ allowed: new Set(["claims@garage.co.il"]), mode: { reply: { ...src, reply_to: "claims@garage.co.il" } } })).toBe(SEND_ERROR.notInsurer);
    expect(err({ allowed: new Set(["x@in.example.com"]), mode: { reply: { ...src, reply_to: "x@in.example.com" } } })).toBe(SEND_ERROR.notInsurer);
    expect(
      (planClaimEmail({ ...base, mode: { new: { recipient: "nope", subject: "s" } } }) as { error: string }).error,
    ).toBe(SEND_ERROR.invalidRecipient);
  });
});
