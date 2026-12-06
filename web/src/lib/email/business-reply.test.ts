import { describe, expect, it } from "vitest";
import type { EmailRow } from "./load";
import { completionsFromBusinessReply, insurerAddresses, reachedInsurer, realAttachmentCount, replyRecipients } from "./business-reply";

const INSURER = "claims@insurer.example.com";
const allowed = new Set([INSURER]);

function reply(over: Partial<EmailRow> = {}): EmailRow {
  return {
    id: "e1", kind: "business", direction: "inbound", delivery_failed: false,
    from_addr: "office@garage.example.com", to_addrs: [INSURER], cc_addrs: [],
    subject: "[OpenTik] RE: הודעה על תאונה — רכב 12345678", text_body: "מצ\"ב רישיון רכב",
    received_at: "2026-11-30T10:00:00Z", attachments_dropped: false, match_method: "subject_id",
    message_id: null, reply_to: null, references: null, handled_at: null, handled_as: null, forward_status: null,
    attachments: [{ id: "a1", filename: "license.jpg", url: null }],
    ...over,
  };
}
const decide = (email: EmailRow, effective: Parameters<typeof completionsFromBusinessReply>[0]["effective"] = "docs_requested") =>
  completionsFromBusinessReply({ email, effective, allowed });

describe("completionsFromBusinessReply", () => {
  it("applies: business reply + real attachment + insurer in To + docs_requested", () => {
    expect(decide(reply())).toBe(true);
  });

  it("insurer only in Cc counts", () => {
    expect(decide(reply({ to_addrs: ["office@garage.example.com"], cc_addrs: [INSURER] }))).toBe(true);
  });

  it("display name and case are ignored", () => {
    expect(decide(reply({ to_addrs: ['"Dana" <CLAIMS@Insurer.example.com>'] }))).toBe(true);
  });

  it("not when the insurer is not a recipient", () => {
    const email = reply({ to_addrs: ["office@garage.example.com"] });
    expect(decide(email)).toBe(false);
    expect(reachedInsurer(email, allowed)).toBe(false);
  });

  it("not when the only attachment is the signature image", () => {
    const email = reply({
      text_body: "מצ\"ב\n[cid:logo.png@01DA1234]",
      attachments: [{ id: "a1", filename: "logo.png", url: null }],
    });
    expect(realAttachmentCount(email)).toBe(0);
    expect(decide(email)).toBe(false);
  });

  it("files dropped as too large still count as files", () => {
    expect(decide(reply({ attachments: [], attachments_dropped: true }))).toBe(true);
  });

  it("not with no attachment", () => {
    expect(decide(reply({ attachments: [] }))).toBe(false);
  });

  it("not for a forward", () => {
    expect(decide(reply({ subject: "FW: הודעה" }))).toBe(false);
  });

  it("not for an insurer email", () => {
    expect(decide(reply({ kind: "insurer" }))).toBe(false);
  });

  it("not unless docs_requested", () => {
    expect(decide(reply(), "sent")).toBe(false);
    expect(decide(reply(), null)).toBe(false);
  });
});

describe("insurerAddresses", () => {
  const inbound = (over: Partial<EmailRow>) => reply({ kind: "other", to_addrs: ["x@in.example.com"], ...over });

  it("the submission's confirmed recipient counts", () => {
    expect(insurerAddresses([], ["Claims <CLAIMS@insurer.example.com>"])).toEqual(new Set([INSURER]));
  });

  it("an insurer-domain sender and its Reply-To count", () => {
    const set = insurerAddresses([inbound({ kind: "insurer", from_addr: "dana@insurer.example.com", reply_to: "desk@insurer.example.com" })], []);
    expect(set).toEqual(new Set(["dana@insurer.example.com", "desk@insurer.example.com"]));
  });

  it("a sender the clerk set a status from counts", () => {
    const set = insurerAddresses([inbound({ from_addr: "hesder@insurer2.example.com", handled_as: "docs_requested" })], []);
    expect(set.has("hesder@insurer2.example.com")).toBe(true);
  });

  it("an appraiser who only mailed the alias does not", () => {
    const set = insurerAddresses([inbound({ from_addr: "appraiser@shamai.example.com" })], [INSURER]);
    expect(set.has("appraiser@shamai.example.com")).toBe(false);
  });

  it("a sender dismissed without a status does not", () => {
    const set = insurerAddresses([inbound({ from_addr: "appraiser@shamai.example.com", handled_as: "none" })], []);
    expect(set.size).toBe(0);
  });

  it("our own outbound recipients and the business's replies do not", () => {
    const set = insurerAddresses(
      [reply({ direction: "outbound", to_addrs: ["appraiser@shamai.example.com"] }), reply({ handled_as: "sent" })],
      [],
    );
    expect(set.size).toBe(0);
  });
});

describe("replyRecipients", () => {
  it("bare, deduped, lower-cased addresses, insurer ones marked; Cc drops what To has", () => {
    const r = replyRecipients(
      { to_addrs: ['"Dana" <CLAIMS@Insurer.example.com>', "me@in.example.com"], cc_addrs: ["office@garage.example.com", "office@garage.example.com", "me@in.example.com"] },
      allowed,
    );
    expect(r.to).toEqual([{ address: INSURER, insurer: true }, { address: "me@in.example.com", insurer: false }]);
    expect(r.cc).toEqual([{ address: "office@garage.example.com", insurer: false }]);
  });

  it("empty lists stay empty", () => {
    expect(replyRecipients({ to_addrs: [], cc_addrs: [] }, allowed)).toEqual({ to: [], cc: [] });
  });
});
