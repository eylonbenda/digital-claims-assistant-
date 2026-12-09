import { describe, expect, it } from "vitest";
import type { Submission } from "@/lib/submission/compose";
import { INBOUND_MAX_BYTES, OUTBOUND_MAX_BYTES, overBudget, storageName } from "./budget";
import { FORWARD_HEADER, addressOf, classifyKind, isAutoReply, isOwnMail, parseAlias, singleReplyTo } from "./classify";
import { emailConfig, inboundAddress } from "./config";
import { FORWARD_SUBJECT_PREFIX, alreadyHasIt, planForward } from "./forward";
import { extractShortIds, matchAck, matchClaim, quotedSubjectTokens, type RecentEmail } from "./match";
import { EMAIL_COPY } from "./copy";
import { MAX_BODY_CHARS, SEND_ERROR, planSend } from "./send";

const DOMAIN = "in.example.com";

describe("emailConfig", () => {
  const full = { EMAIL_PROVIDER_API_KEY: "k", EMAIL_WEBHOOK_SECRET: "s", EMAIL_INBOUND_DOMAIN: "IN.Example.com" };

  it("is on only when all three variables are set", () => {
    expect(emailConfig(full)).toEqual({ apiKey: "k", webhookSecret: "s", inboundDomain: DOMAIN });
    for (const key of Object.keys(full)) {
      expect(emailConfig({ ...full, [key]: undefined })).toBeNull();
      expect(emailConfig({ ...full, [key]: "  " })).toBeNull();
    }
  });

  it("builds a business address", () => {
    expect(inboundAddress("a-x1", DOMAIN)).toBe("a-x1@in.example.com");
  });
});

describe("addressOf / parseAlias", () => {
  it("reads a named or bare address, lower-cased", () => {
    expect(addressOf("Name <A@B.co>")).toBe("a@b.co");
    expect(addressOf("  A@B.co ")).toBe("a@b.co");
    expect(addressOf("no address here")).toBe("");
  });

  it("finds the alias of the first recipient on our domain", () => {
    expect(parseAlias(["Bob <b@x.com>", "Moshe-X7@in.example.com"], DOMAIN)).toBe("moshe-x7");
    expect(parseAlias(["b@x.com"], DOMAIN)).toBeNull();
    // A lookalike domain is not ours.
    expect(parseAlias(["a@evil-in.example.com", "a@in.example.com.evil.io"], DOMAIN)).toBeNull();
  });
});

describe("classifyKind", () => {
  it("recognises the business mailbox, insurers by domain or subdomain, and the rest", () => {
    expect(classifyKind("Dana <Claims@Garage.co.il>", "claims@garage.co.il", [])).toBe("business");
    expect(classifyKind("x@fnx.co.il", null, ["fnx.co.il"])).toBe("insurer");
    expect(classifyKind("x@claims.fnx.co.il", null, ["fnx.co.il"])).toBe("insurer");
    expect(classifyKind("x@notfnx.co.il", null, ["fnx.co.il"])).toBe("other");
    expect(classifyKind("x@gmail.com", null, ["fnx.co.il", ""])).toBe("other");
  });

  it("never calls anything 'business' without a known mailbox", () => {
    expect(classifyKind("claims@garage.co.il", null, [])).toBe("other");
  });
});

describe("isOwnMail — loop guard", () => {
  it("is true for a sender on our inbound domain", () => {
    expect(isOwnMail({ from: "OpenTik <moshe-x7@in.example.com>", headers: {} }, DOMAIN)).toBe(true);
  });

  it("is true for our forward header in any case", () => {
    expect(isOwnMail({ from: "x@garage.co.il", headers: { [FORWARD_HEADER.toLowerCase()]: "1" } }, DOMAIN)).toBe(true);
    expect(isOwnMail({ from: "x@garage.co.il", headers: { [FORWARD_HEADER]: "1" } }, DOMAIN)).toBe(true);
  });

  it("is false for an insurer with unrelated headers", () => {
    expect(isOwnMail({ from: "x@fnx.co.il", headers: { "X-Mailer": "Outlook" } }, DOMAIN)).toBe(false);
  });
});

describe("matchClaim", () => {
  const A = "6e7e3dc4-f538-4a26-8f2c-60b05adf6f75";
  const B = "0295502a-74c5-4ebb-b217-0c4857487fed";
  const none = { inReplyTo: null, references: [] };
  const noThread = new Map<string, string>();

  it("matches the short id even with an 8-digit plate beside it", () => {
    const subject = "תביעת נזקי רכוש — מבוטחכם 19510404 — נפגע 4521837 — 6e7e3dc4";
    expect(extractShortIds(subject)).toEqual(["19510404", "6e7e3dc4"]);
    expect(matchClaim({ subject, ...none }, { claimIds: [A, B], claimByMessageId: noThread })).toEqual({
      claimId: A, method: "subject_id",
    });
  });

  it("survives Fwd/RE prefixes and upper case", () => {
    expect(
      matchClaim({ subject: "Fwd: RE: בקשת הסדר — 6E7E3DC4", ...none }, { claimIds: [A], claimByMessageId: noThread }),
    ).toEqual({ claimId: A, method: "subject_id" });
  });

  it("does not match a token that belongs to no claim of this business", () => {
    expect(matchClaim({ subject: "— 6e7e3dc4", ...none }, { claimIds: [B], claimByMessageId: noThread })).toBeNull();
  });

  it("does not trust two tokens that name two claims, and falls back to the thread", () => {
    const subject = "6e7e3dc4 0295502a";
    const candidates = { claimIds: [A, B], claimByMessageId: new Map([["<m1>", B]]) };
    expect(matchClaim({ subject, ...none }, candidates)).toBeNull();
    expect(matchClaim({ subject, inReplyTo: "<m1>", references: [] }, candidates)).toEqual({
      claimId: B, method: "thread",
    });
  });

  it("matches by References when there is no token", () => {
    expect(
      matchClaim(
        { subject: "אישור קבלה", inReplyTo: null, references: ["<x>", "<known>"] },
        { claimIds: [A], claimByMessageId: new Map([["<known>", A]]) },
      ),
    ).toEqual({ claimId: A, method: "thread" });
  });

  it("returns null with nothing to go on", () => {
    expect(matchClaim({ subject: "שלום", ...none }, { claimIds: [A], claimByMessageId: noThread })).toBeNull();
  });

  // Shlomo's CRM, 2026-12-03: subject replaced by its claim number, no thread headers.
  const crmText = [
    "מספרכם  261200030296",
    "",
    "------------------- Original Message -------------------",
    "מ: מוסך שגיא (OpenTik) ( garage@in.example.com )",
    "נושא: [זהירות מייל חיצוני] : בקשת הסדר — מבוטחכם 7520409 — 6e7e3dc4",
  ].join("\r\n");

  it("falls back to the subject of the message quoted in the body", () => {
    expect(
      matchClaim({ subject: "261200030296 CRM:0494000011926", ...none, text: crmText }, { claimIds: [A, B], claimByMessageId: noThread }),
    ).toEqual({ claimId: A, method: "subject_id" });
    expect(quotedSubjectTokens("> Subject: RE: הודעה — 0295502A")).toEqual(["0295502a"]);
  });

  it("the thread still wins over the quoted subject", () => {
    expect(
      matchClaim(
        { subject: "x", inReplyTo: "<m1>", references: [], text: crmText },
        { claimIds: [A, B], claimByMessageId: new Map([["<m1>", B]]) },
      ),
    ).toEqual({ claimId: B, method: "thread" });
  });

  it("ignores ids in the free text, and quoted subjects naming two claims", () => {
    const ids = { claimIds: [A, B], claimByMessageId: noThread };
    expect(matchClaim({ subject: "x", ...none, text: "ראו תיק 6e7e3dc4" }, ids)).toBeNull();
    expect(matchClaim({ subject: "x", ...none, text: "Subject: 6e7e3dc4\nנושא: 0295502a" }, ids)).toBeNull();
  });

  describe("by the insurer's own number (migration 022)", () => {
    const refs = [
      { claimId: A, claimNumber: "0261200030296", policyNumber: null, closed: false },
      { claimId: B, claimNumber: null, policyNumber: null, closed: false },
    ];

    it("files Shlomo's CRM mail on the claim holding its claim number", () => {
      expect(
        matchClaim({ subject: "261200030296 CRM:0494000011926", ...none }, { claimIds: [A, B], claimByMessageId: noThread, insurerRefs: refs }),
      ).toEqual({ claimId: A, method: "insurer_number" });
    });

    it("comes after the short id and the thread", () => {
      const subject = "261200030296 — 0295502a";
      expect(matchClaim({ subject, ...none }, { claimIds: [A, B], claimByMessageId: noThread, insurerRefs: refs }))
        .toEqual({ claimId: B, method: "subject_id" });
      expect(
        matchClaim({ subject: "261200030296", inReplyTo: "<m1>", references: [] }, { claimIds: [A, B], claimByMessageId: new Map([["<m1>", B]]), insurerRefs: refs }),
      ).toEqual({ claimId: B, method: "thread" });
    });

    it("is skipped when no numbers are stored (before the migration)", () => {
      expect(matchClaim({ subject: "261200030296", ...none }, { claimIds: [A, B], claimByMessageId: noThread })).toBeNull();
    });

    it("the quoted short id wins over a stored insurer number", () => {
      expect(
        matchClaim({ subject: "261200030296 CRM:0494000011926", ...none, text: crmText }, { claimIds: [A, B], claimByMessageId: noThread, insurerRefs: [{ claimId: B, claimNumber: "261200030296", policyNumber: null, closed: false }] }),
      ).toEqual({ claimId: A, method: "subject_id" });
    });
  });
});

describe("matchAck", () => {
  const A = "6e7e3dc4-f538-4a26-8f2c-60b05adf6f75";
  const B = "0295502a-74c5-4ebb-b217-0c4857487fed";
  const INSURER = "claims@we-sure.co.il";
  const sent = (claimId: string, to = INSURER): RecentEmail => ({
    direction: "outbound", claimId, from: "cohen@in.example.com", to: [to], matchMethod: null,
  });
  const ack = (claimId: string, from = INSURER): RecentEmail => ({
    direction: "inbound", claimId, from, to: ["cohen@in.example.com"], matchMethod: "auto_ack",
  });

  it("files the first message from the address one recent send went to", () => {
    expect(matchAck(INSURER, [sent(A)])).toBe(A);
  });

  it("ignores the case of the recipient address", () => {
    expect(matchAck(INSURER, [sent(A, "Claims@We-Sure.co.il")])).toBe(A);
  });

  it("does not file a second message for the same send", () => {
    expect(matchAck(INSURER, [sent(A), ack(A)])).toBeNull();
  });

  it("does not guess between two claims sent to the same address", () => {
    expect(matchAck(INSURER, [sent(A), sent(B)])).toBeNull();
  });

  it("allows one acknowledgement per send when one claim was sent twice", () => {
    expect(matchAck(INSURER, [sent(A), sent(A), ack(A)])).toBe(A);
    expect(matchAck(INSURER, [sent(A), sent(A), ack(A), ack(A)])).toBeNull();
  });

  it("does not match a sender nothing was sent to", () => {
    expect(matchAck("someone@fnx.co.il", [sent(A)])).toBeNull();
    expect(matchAck(INSURER, [])).toBeNull();
    expect(matchAck("", [sent(A, "")])).toBeNull();
  });

  it("is not blocked by mail that was filed some other way, or from someone else", () => {
    const bySubject: RecentEmail = { ...ack(A), matchMethod: "subject_id" };
    expect(matchAck(INSURER, [sent(A), bySubject, ack(A, "other@fnx.co.il")])).toBe(A);
  });

  it("ignores a send that is on no claim", () => {
    expect(matchAck(INSURER, [{ ...sent(A), claimId: null }])).toBeNull();
  });
});

describe("budget / storageName", () => {
  it("compares the total against the limit, inclusive", () => {
    expect(overBudget([10e6, 11e6], OUTBOUND_MAX_BYTES)).toBe(true);
    expect(overBudget([OUTBOUND_MAX_BYTES], OUTBOUND_MAX_BYTES)).toBe(false);
    expect(overBudget([], INBOUND_MAX_BYTES)).toBe(false);
  });

  it("never lets a filename become a path", () => {
    const name = storageName(2, "../סריקה 1.pdf");
    expect(name).toMatch(/^2-[A-Za-z0-9._-]+\.pdf$/);
    expect(name).not.toContain("..");
    expect(name).not.toContain("/");
    expect(storageName(1, "a/../../b.jpg")).not.toMatch(/\.\.|\//);
    expect(storageName(0, "")).toBe("0-file");
    expect(storageName(0, "חשבונית")).toBe("0-file");
    expect(storageName(4, "אישור.PDF")).toBe("4-file.pdf");
    expect(storageName(5, "scan.final.jpg")).toBe("5-scan.final.jpg");
    expect(storageName(3, "x".repeat(200) + ".pdf").length).toBeLessThanOrEqual(82);
  });
});

describe("planSend", () => {
  const submission = { subject: "תביעת נזקי רכוש — 6e7e3dc4", body: "שלום רב,\nמצורפת דרישתנו." } as Submission;
  const business = { name: "מוסך כהן", claimsMailbox: "Claims@Garage.co.il", inboundAlias: "cohen-x7k2" };
  const base = { business, inboundDomain: DOMAIN, recipient: " Claims@FNX.co.il ", submission, sizes: [1000] };

  it("plans a message from the business's system address with the business in copy", () => {
    expect(planSend(base)).toEqual({
      from: '"מוסך כהן (OpenTik)" <cohen-x7k2@in.example.com>',
      replyTo: "cohen-x7k2@in.example.com",
      to: "claims@fnx.co.il",
      cc: ["claims@garage.co.il"],
      subject: submission.subject,
      text: submission.body,
    });
  });

  it("reports the first failing condition, in order", () => {
    const broken = {
      ...base, submission: null, business: { ...business, inboundAlias: null },
      recipient: "nope", sizes: [OUTBOUND_MAX_BYTES + 1],
    };
    expect(planSend(broken)).toEqual({ error: SEND_ERROR.noSubmission });
    expect(planSend({ ...broken, submission })).toEqual({ error: SEND_ERROR.notEnabled });
    expect(planSend({ ...broken, submission, business })).toEqual({ error: SEND_ERROR.invalidRecipient });
    expect(planSend({ ...base, sizes: [OUTBOUND_MAX_BYTES + 1] })).toEqual({ error: SEND_ERROR.tooLarge });
  });

  it("refuses our own address or the business's own mailbox as the insurer", () => {
    expect(planSend({ ...base, recipient: "other-biz@in.example.com" })).toEqual({ error: SEND_ERROR.notInsurer });
    expect(planSend({ ...base, recipient: "claims@garage.co.il" })).toEqual({ error: SEND_ERROR.notInsurer });
  });

  it("sends the clerk's edited body in place of the generated one, subject untouched", () => {
    const plan = planSend({ ...base, body: "שלום,\r\nנא לטפל בדחיפות.\r\n" });
    expect(plan).toMatchObject({ subject: submission.subject, text: "שלום,\nנא לטפל בדחיפות.\n" });
  });

  it("refuses an edited body that is empty or too long", () => {
    expect(planSend({ ...base, body: " \n " })).toEqual({ error: EMAIL_COPY.emptyBody });
    expect(planSend({ ...base, body: "x".repeat(MAX_BODY_CHARS + 1) })).toEqual({ error: EMAIL_COPY.bodyTooLong });
    expect(planSend({ ...base, body: "x".repeat(MAX_BODY_CHARS) })).toMatchObject({ to: "claims@fnx.co.il" });
  });

  it("sends without a copy when no claims mailbox is set", () => {
    const plan = planSend({ ...base, business: { ...business, claimsMailbox: null } });
    expect("cc" in plan && plan.cc).toEqual([]);
  });

  it("keeps quotes and line breaks out of the display name", () => {
    const plan = planSend({ ...base, business: { ...business, name: 'מוסך "כהן"\r\nBcc: x@evil.io' } });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.from).not.toMatch(/[\r\n]/);
    expect(plan.from.match(/"/g)).toHaveLength(2);
    expect(planSend({ ...base, business: { ...business, name: "  " } })).toMatchObject({
      from: "OpenTik <cohen-x7k2@in.example.com>",
    });
  });
});

describe("alreadyHasIt", () => {
  const msg = { from: "Dana <dana@fnx.co.il>", to: ["cohen@in.example.com"], cc: [] as string[] };
  it("is false for mail the business has not seen", () => {
    expect(alreadyHasIt(msg, "claims@garage.co.il")).toBe(false);
    expect(alreadyHasIt(msg, null)).toBe(false);
  });
  it("is true when the business wrote it or was addressed directly", () => {
    expect(alreadyHasIt({ ...msg, from: "Garage <Claims@Garage.co.il>" }, "claims@garage.co.il")).toBe(true);
    expect(alreadyHasIt({ ...msg, cc: ["claims@garage.co.il"] }, "Claims@garage.co.il")).toBe(true);
    expect(alreadyHasIt({ ...msg, to: [...msg.to, "<claims@garage.co.il>"] }, "claims@garage.co.il")).toBe(true);
  });
});

describe("planForward", () => {
  const email = { from: "Dana <dana@fnx.co.il>", subject: "RE: תביעה — 6e7e3dc4", text: " קיבלנו. \n" };

  it("copies the message to the business mailbox, naming the original sender", () => {
    expect(planForward(email, "Claims@Garage.co.il", DOMAIN, "cohen-x7k2")).toEqual({
      to: "claims@garage.co.il",
      from: "OpenTik <cohen-x7k2@in.example.com>",
      replyTo: ["dana@fnx.co.il", "cohen-x7k2@in.example.com"],
      subject: `${FORWARD_SUBJECT_PREFIX}RE: תביעה — 6e7e3dc4`,
      text: "התקבל מייל מאת dana@fnx.co.il.\n\nקיבלנו.",
    });
  });

  it("still names the sender when the message has no text", () => {
    expect(planForward({ ...email, text: null }, "claims@garage.co.il", DOMAIN, "a")?.text).toBe(
      "התקבל מייל מאת dana@fnx.co.il.",
    );
  });

  it("replies to the copy reach the insurer, and still us", () => {
    expect(planForward(email, "claims@garage.co.il", DOMAIN, "a")?.replyTo).toEqual(["dana@fnx.co.il", "a@in.example.com"]);
    expect(planForward({ ...email, from: "" }, "claims@garage.co.il", DOMAIN, "a")?.replyTo).toEqual(["a@in.example.com"]);
  });

  it("does nothing without a claims mailbox", () => {
    expect(planForward(email, null, DOMAIN, "a")).toBeNull();
    expect(planForward(email, "not an address", DOMAIN, "a")).toBeNull();
  });
});

describe("isAutoReply", () => {
  it("reads RFC 3834 Auto-Submitted, except an explicit \"no\"", () => {
    expect(isAutoReply({ "auto-submitted": "auto-replied" })).toBe(true);
    expect(isAutoReply({ "auto-submitted": " No " })).toBe(false);
  });

  it("reads the common vendor markers", () => {
    expect(isAutoReply({ "x-autoreply": "yes" })).toBe(true);
    expect(isAutoReply({ "x-autorespond": "1" })).toBe(true);
    expect(isAutoReply({ precedence: "auto_reply" })).toBe(true);
  });

  it("is false for ordinary mail", () => {
    expect(isAutoReply({ precedence: "bulk" })).toBe(false);
    expect(isAutoReply({})).toBe(false);
  });
});

describe("isAutoReply — review fix", () => {
  it("auto-generated system mail (e.g. a portal notice asking for documents) is not an auto-reply", () => {
    expect(isAutoReply({ "auto-submitted": "auto-generated" })).toBe(false);
    expect(isAutoReply({ "auto-submitted": "auto-replied; owner-email=x" })).toBe(true);
  });
});

describe("singleReplyTo", () => {
  it("is null for a missing or empty header", () => {
    expect(singleReplyTo(null)).toBeNull();
    expect(singleReplyTo("")).toBeNull();
  });
  it("returns the bare lower-cased address, display name or not", () => {
    expect(singleReplyTo('"דנה" <Dana@FNX.co.il>')).toBe("dana@fnx.co.il");
    expect(singleReplyTo("Dana@fnx.co.il")).toBe("dana@fnx.co.il");
  });
  it("keeps a comma inside a quoted display name", () => {
    expect(singleReplyTo('"Cohen, Dana" <dana@fnx.co.il>')).toBe("dana@fnx.co.il");
  });
  it("is null for two addresses", () => {
    expect(singleReplyTo("a@fnx.co.il, b@fnx.co.il")).toBeNull();
    expect(singleReplyTo("<a@fnx.co.il>, <b@fnx.co.il>")).toBeNull();
  });
  it("is null when it is not an address", () => {
    expect(singleReplyTo("not an address")).toBeNull();
  });
});
