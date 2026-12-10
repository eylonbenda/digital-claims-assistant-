import { describe, expect, it } from "vitest";
import { INBOUND_MAX_BYTES } from "./budget";
import { FORWARD_HEADER } from "./classify";
import { ingestInbound, type AttachmentRow, type EmailRow, type EmailStore } from "./ingest";
import type { InsurerRef } from "./insurer-ref";
import type { PlateClaim } from "./plate-match";
import { ACK_WINDOW_MS, type RecentEmail } from "./match";
import type { InboundEmail } from "./types";

const DOMAIN = "in.example.com";
const CLAIM = "6e7e3dc4-f538-4a26-8f2c-60b05adf6f75";
const OTHER_CLAIM = "0295502a-74c5-4ebb-b217-0c4857487fed";

type Fake = EmailStore & {
  emails: EmailRow[];
  attachments: AttachmentRow[];
  uploads: { path: string; size: number; mime: string | null }[];
  // Outbound messages, which ingest never writes: agent, claim, recipient, time sent.
  sent: { agentId: string; claimId: string; to: string; at: string }[];
  // Open claims for the plate + insurer match, per business, and the numbers saved.
  plates: Record<string, PlateClaim[]>;
  savedNumbers: { claimId: string; value: string; emailId: string }[];
};

// Two businesses: "cohen" owns CLAIM, "levi" owns OTHER_CLAIM.
function fakeStore(over: Partial<EmailStore> = {}): Fake {
  const agents: Record<string, { id: string; claims_mailbox: string | null }> = {
    cohen: { id: "agent-cohen", claims_mailbox: "claims@garage.co.il" },
    levi: { id: "agent-levi", claims_mailbox: null },
  };
  const claims: Record<string, string[]> = { "agent-cohen": [CLAIM], "agent-levi": [OTHER_CLAIM] };
  // Insurer numbers the clerk stored (migration 022): both claims hold the same claim
  // number, each at its own business.
  const refs: Record<string, InsurerRef[]> = {
    "agent-cohen": [{ claimId: CLAIM, claimNumber: "0261200030296", policyNumber: "110569813526", closed: false }],
    "agent-levi": [{ claimId: OTHER_CLAIM, claimNumber: "0261200030296", policyNumber: null, closed: false }],
  };
  const store: Fake = {
    emails: [], attachments: [], uploads: [], sent: [], plates: {}, savedNumbers: [],
    plateClaims: async (agentId) => store.plates[agentId] ?? [],
    saveStatedClaimNumber: async (claimId, value, emailId) => {
      store.savedNumbers.push({ claimId, value, emailId });
      return true;
    },
    hasProviderId: async (id) => store.emails.some((e) => e.provider_id === id),
    agentByAlias: async (alias) => agents[alias] ?? null,
    claimIds: async (agentId) => claims[agentId] ?? [],
    insurerRefs: async (agentId) => refs[agentId] ?? [],
    threadIndex: async (agentId) =>
      new Map(
        store.emails
          .filter((e) => e.agent_id === agentId && e.claim_id && e.message_id)
          .map((e) => [e.message_id!, e.claim_id!]),
      ),
    recentEmails: async (agentId, since): Promise<RecentEmail[]> => [
      ...store.sent
        .filter((m) => m.agentId === agentId && m.at >= since)
        .map((m) => ({ direction: "outbound" as const, claimId: m.claimId, from: "", to: [m.to], matchMethod: null })),
      ...store.emails
        .filter((e) => e.agent_id === agentId)
        .map((e) => ({ direction: e.direction, claimId: e.claim_id, from: e.from_addr, to: e.to_addrs, matchMethod: e.match_method })),
    ],
    upload: async (path, bytes, mime) => { store.uploads.push({ path, size: bytes.length, mime }); },
    insertEmail: async (row) => { store.emails.push(row); },
    insertAttachments: async (rows) => { store.attachments.push(...rows); },
    ...over,
  };
  return store;
}

function email(over: Partial<InboundEmail> = {}): InboundEmail {
  return {
    providerId: "prov-1", messageId: "<m1@fnx.co.il>", inReplyTo: null, replyTo: null, references: [],
    from: "Dana <dana@fnx.co.il>", to: ["cohen@in.example.com"], cc: [],
    subject: "RE: תביעת נזקי רכוש — 6e7e3dc4", text: "קיבלנו.", headers: {}, attachments: [],
    ...over,
  };
}
const file = (filename: string, size = 3) => ({
  filename, mime: "application/pdf", size, download: async () => new Uint8Array(size),
});
const opts = { inboundDomain: DOMAIN, insurerDomains: ["fnx.co.il"], newId: () => "email-1" };

describe("ingestInbound", () => {
  it("stores a reply and files it on the claim named in the subject", async () => {
    const store = fakeStore();
    const result = await ingestInbound(email({ attachments: [file("אישור.pdf")] }), store, opts);

    expect(result).toMatchObject({
      outcome: "stored", emailId: "email-1", agentId: "agent-cohen", claimId: CLAIM, kind: "insurer",
      // Handed on for the copy to the business.
      alias: "cohen", claimsMailbox: "claims@garage.co.il",
    });
    expect(result.outcome === "stored" && result.files.map((f) => f.filename)).toEqual(["אישור.pdf"]);
    expect(store.emails).toHaveLength(1);
    expect(store.emails[0]).toMatchObject({
      id: "email-1", agent_id: "agent-cohen", claim_id: CLAIM, direction: "inbound", kind: "insurer",
      provider_id: "prov-1", from_addr: "dana@fnx.co.il", match_method: "subject_id",
      text_body: "קיבלנו.", attachments_dropped: false,
    });
    expect(store.uploads).toEqual([{ path: "emails/agent-cohen/email-1/0-file.pdf", size: 3, mime: "application/pdf" }]);
    expect(store.attachments).toEqual([
      { email_id: "email-1", filename: "אישור.pdf", mime: "application/pdf", size_bytes: 3, storage_path: "emails/agent-cohen/email-1/0-file.pdf" },
    ]);
  });

  it("does nothing on a second delivery of the same message", async () => {
    const store = fakeStore();
    await ingestInbound(email({ attachments: [file("a.pdf")] }), store, opts);
    expect(await ingestInbound(email({ attachments: [file("a.pdf")] }), store, opts)).toEqual({ outcome: "duplicate" });
    expect(store.emails).toHaveLength(1);
    expect(store.uploads).toHaveLength(1);
  });

  it("never files a message on another business's claim", async () => {
    const store = fakeStore();
    // Sent to levi, but the subject carries cohen's claim id.
    const result = await ingestInbound(email({ to: ["levi@in.example.com"] }), store, opts);
    expect(result).toMatchObject({ outcome: "stored", agentId: "agent-levi", claimId: null });
    expect(store.emails[0]).toMatchObject({ agent_id: "agent-levi", claim_id: null, match_method: null });
  });

  it("stores a message it cannot file, for manual assignment", async () => {
    const store = fakeStore();
    const result = await ingestInbound(email({ subject: "תביעה 2026/4471 — עדכון" }), store, opts);
    expect(result).toMatchObject({ outcome: "stored", claimId: null });
  });

  describe("insurer system mail with only the insurer's numbers (Shlomo, 2026-12-03)", () => {
    const shlomo = (subject: string, to = "cohen@in.example.com") =>
      email({ from: "claims@shlomo-bit.co.il", to: [to], subject, text: null, messageId: "<crm@shlomo-bit.co.il>" });

    it("files it on the claim holding the number, leading zero or not", async () => {
      const store = fakeStore();
      const result = await ingestInbound(shlomo("261200030296 CRM:0494000011926"), store, opts);
      expect(result).toMatchObject({ outcome: "stored", claimId: CLAIM });
      expect(store.emails[0]).toMatchObject({ claim_id: CLAIM, match_method: "insurer_number" });
    });

    it("files a policy-number-only letter on the open claim with that policy", async () => {
      const store = fakeStore();
      const result = await ingestInbound(shlomo("מכתב דרישת מסמכים 110569813526"), store, opts);
      expect(result).toMatchObject({ claimId: CLAIM });
    });

    it("only looks at the receiving business's claims", async () => {
      const store = fakeStore();
      await ingestInbound(shlomo("261200030296", "levi@in.example.com"), store, opts);
      expect(store.emails[0]).toMatchObject({ agent_id: "agent-levi", claim_id: OTHER_CLAIM });
    });

    it("leaves it in the inbox when no claim holds the number", async () => {
      const store = fakeStore({ insurerRefs: async () => [] });
      const result = await ingestInbound(shlomo("261200030296 CRM:0494000011926"), store, opts);
      expect(result).toMatchObject({ outcome: "stored", claimId: null });
      expect(store.emails[0].match_method).toBeNull();
    });
  });

  it("follows a thread once its first message is on a claim", async () => {
    const store = fakeStore();
    let n = 0;
    const o = { ...opts, newId: () => `email-${++n}` };
    await ingestInbound(email(), store, o);
    const reply = email({ providerId: "prov-2", messageId: "<m2@fnx.co.il>", subject: "עדכון", inReplyTo: "<m1@fnx.co.il>" });
    expect(await ingestInbound(reply, store, o)).toMatchObject({ outcome: "stored", claimId: CLAIM });
    expect(store.emails[1].match_method).toBe("thread");
  });

  it("drops our own forwarded copy before touching the database", async () => {
    const calls: string[] = [];
    const store = fakeStore({ hasProviderId: async () => { calls.push("hasProviderId"); return false; } });
    expect(await ingestInbound(email({ headers: { [FORWARD_HEADER.toLowerCase()]: "1" } }), store, opts)).toEqual({ outcome: "own_mail" });
    expect(await ingestInbound(email({ from: "OpenTik <cohen@in.example.com>" }), store, opts)).toEqual({ outcome: "own_mail" });
    expect(calls).toEqual([]);
    expect(store.emails).toHaveLength(0);
  });

  it("reports an address nobody owns without storing anything", async () => {
    const store = fakeStore();
    expect(await ingestInbound(email({ to: ["nobody@in.example.com"] }), store, opts)).toEqual({ outcome: "unknown_alias" });
    expect(await ingestInbound(email({ to: ["x@elsewhere.com"] }), store, opts)).toEqual({ outcome: "unknown_alias" });
    expect(store.emails).toHaveLength(0);
  });

  it("finds the business when it is only in copy", async () => {
    const store = fakeStore();
    const result = await ingestInbound(email({ to: ["someone@fnx.co.il"], cc: ["Cohen@in.example.com"] }), store, opts);
    expect(result).toMatchObject({ outcome: "stored", agentId: "agent-cohen" });
  });

  it("stores an oversized message without its files and says so", async () => {
    const store = fakeStore();
    await ingestInbound(email({ attachments: [file("big.pdf", INBOUND_MAX_BYTES), file("more.pdf", 1)] }), store, opts);
    expect(store.uploads).toHaveLength(0);
    expect(store.attachments).toHaveLength(0);
    expect(store.emails[0].attachments_dropped).toBe(true);
  });

  it("does not flag a message that simply has no attachments", async () => {
    const store = fakeStore();
    await ingestInbound(email(), store, opts);
    expect(store.emails[0].attachments_dropped).toBe(false);
  });

  it("never turns an attachment filename into a path", async () => {
    const store = fakeStore();
    await ingestInbound(email({ attachments: [file("../../סריקה 1.pdf"), file("")] }), store, opts);
    for (const u of store.uploads) {
      expect(u.path.startsWith("emails/agent-cohen/email-1/")).toBe(true);
      expect(u.path.slice("emails/agent-cohen/email-1/".length)).not.toMatch(/\/|\.\./);
    }
    expect(store.attachments.map((a) => a.filename)).toEqual(["../../סריקה 1.pdf", "file"]);
  });

  it("stores a message with no text body", async () => {
    const store = fakeStore();
    await ingestInbound(email({ text: null }), store, opts);
    expect(store.emails[0].text_body).toBeNull();
  });

  it("labels mail from the business's own mailbox, and unknown senders", async () => {
    const store = fakeStore();
    let n = 0;
    const o = { ...opts, newId: () => `email-${++n}` };
    await ingestInbound(email({ from: "claims@garage.co.il" }), store, o);
    await ingestInbound(email({ providerId: "prov-2", from: "x@gmail.com" }), store, o);
    expect(store.emails.map((e) => e.kind)).toEqual(["business", "other"]);
  });

  describe("an automatic acknowledgement with nothing to match on", () => {
    const NOW = new Date("2026-11-24T10:01:35Z");
    const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    const ackMail = (over: Partial<InboundEmail> = {}) =>
      email({ from: "weSure <Claims@we-sure.co.il>", subject: "תגובה על פנייתך", ...over });
    let n = 0;
    const o = () => ({ ...opts, now: () => NOW, newId: () => `email-${++n}` });

    it("is filed on the claim just sent to that address", async () => {
      const store = fakeStore();
      store.sent.push({ agentId: "agent-cohen", claimId: CLAIM, to: "claims@we-sure.co.il", at: ago(99_000) });
      expect(await ingestInbound(ackMail(), store, o())).toMatchObject({ outcome: "stored", claimId: CLAIM });
      expect(store.emails[0]).toMatchObject({ claim_id: CLAIM, match_method: "auto_ack" });
    });

    it("is left for the clerk when the send is older than the window", async () => {
      const store = fakeStore();
      store.sent.push({ agentId: "agent-cohen", claimId: CLAIM, to: "claims@we-sure.co.il", at: ago(ACK_WINDOW_MS + 1000) });
      expect(await ingestInbound(ackMail(), store, o())).toMatchObject({ outcome: "stored", claimId: null });
      expect(store.emails[0].match_method).toBeNull();
    });

    it("files only the first message; a second from the same address goes to the inbox", async () => {
      const store = fakeStore();
      store.sent.push({ agentId: "agent-cohen", claimId: CLAIM, to: "claims@we-sure.co.il", at: ago(60_000) });
      const opt = o();
      await ingestInbound(ackMail(), store, opt);
      await ingestInbound(ackMail({ providerId: "prov-2", messageId: "<m2@we-sure.co.il>" }), store, opt);
      expect(store.emails.map((e) => e.claim_id)).toEqual([CLAIM, null]);
    });

    it("never uses another business's send", async () => {
      const store = fakeStore();
      store.sent.push({ agentId: "agent-levi", claimId: OTHER_CLAIM, to: "claims@we-sure.co.il", at: ago(60_000) });
      expect(await ingestInbound(ackMail(), store, o())).toMatchObject({ outcome: "stored", claimId: null });
    });

    it("does not look at recent sends when the subject already names the claim", async () => {
      const store = fakeStore({ recentEmails: async () => { throw new Error("not needed"); } });
      await ingestInbound(email(), store, o());
      expect(store.emails[0].match_method).toBe("subject_id");
    });
  });

  it("writes no row when an attachment cannot be stored, so the retry can", async () => {
    const store = fakeStore({ upload: async () => { throw new Error("storage down"); } });
    await expect(ingestInbound(email({ attachments: [file("a.pdf")] }), store, opts)).rejects.toThrow("storage down");
    expect(store.emails).toHaveLength(0);
    // The retry is not mistaken for a duplicate.
    expect(await store.hasProviderId("prov-1")).toBe(false);
  });

  it("stores an automatic reply as already handled", async () => {
    const store = fakeStore();
    const now = new Date("2026-11-28T09:00:00Z");
    await ingestInbound(email({ headers: { "auto-submitted": "auto-replied" } }), store, { ...opts, now: () => now });
    expect(store.emails[0]).toMatchObject({ handled_as: "auto", handled_at: now.toISOString() });
  });

  it("leaves an ordinary reply unhandled", async () => {
    const store = fakeStore();
    await ingestInbound(email(), store, opts);
    expect(store.emails[0].handled_at).toBeUndefined();
  });
});

describe("ingestInbound: Reply-To and References", () => {
  it("stores the sender's Reply-To and References", async () => {
    const store = fakeStore();
    await ingestInbound(
      email({ replyTo: '"דנה" <Dana@FNX.co.il>', references: ["<a@x>", "<b@x>"] }),
      store, { inboundDomain: DOMAIN, insurerDomains: ["fnx.co.il"] },
    );
    expect(store.emails[0].reply_to).toBe("dana@fnx.co.il");
    expect(store.emails[0].references).toEqual(["<a@x>", "<b@x>"]);
  });

  it("drops a multi-address Reply-To", async () => {
    const store = fakeStore();
    await ingestInbound(
      email({ replyTo: "a@fnx.co.il, b@fnx.co.il" }),
      store, { inboundDomain: DOMAIN, insurerDomains: ["fnx.co.il"] },
    );
    expect(store.emails[0].reply_to).toBeNull();
    expect(store.emails[0].references).toBeNull();
  });
});

describe("ingestInbound: an insurer's first message (plate + insurer)", () => {
  const first = (over: Partial<InboundEmail> = {}) =>
    email({
      from: "tviot <tviot@fnx.co.il>", subject: "נפתחה תביעה 7426000030052", inReplyTo: null, references: [],
      text: "שלום רב, בחברתנו נפתחה תביעה. מספר רישוי:294-24-804.",
      ...over,
    });

  it("files it on the one open claim with that plate at that insurer, and saves the claim number", async () => {
    const store = fakeStore();
    store.plates["agent-cohen"] = [{ claimId: CLAIM, plates: ["29424804"], domains: ["fnx.co.il"] }];
    const result = await ingestInbound(first(), store, opts);
    expect(result).toMatchObject({ outcome: "stored", claimId: CLAIM });
    expect(store.emails[0]).toMatchObject({ claim_id: CLAIM, match_method: "plate_insurer" });
    expect(store.savedNumbers).toEqual([{ claimId: CLAIM, value: "7426000030052", emailId: "email-1" }]);
  });

  it("leaves it unfiled when the plate fits two open claims", async () => {
    const store = fakeStore();
    store.plates["agent-cohen"] = [
      { claimId: CLAIM, plates: ["29424804"], domains: ["fnx.co.il"] },
      { claimId: OTHER_CLAIM, plates: ["29424804"], domains: ["fnx.co.il"] },
    ];
    await ingestInbound(first(), store, opts);
    expect(store.emails[0]).toMatchObject({ claim_id: null, match_method: null });
    expect(store.savedNumbers).toEqual([]);
  });

  it("never looks at another business's claims", async () => {
    const store = fakeStore();
    store.plates["agent-levi"] = [{ claimId: OTHER_CLAIM, plates: ["29424804"], domains: ["fnx.co.il"] }];
    await ingestInbound(first(), store, opts);
    expect(store.emails[0].claim_id).toBeNull();
  });

  it("does not save a number another claim of the business already holds", async () => {
    const store = fakeStore();
    store.plates["agent-cohen"] = [{ claimId: OTHER_CLAIM, plates: ["29424804"], domains: ["fnx.co.il"] }];
    // CLAIM (cohen's refs) holds 0261200030296; the message states the same number.
    await ingestInbound(first({ subject: "עדכון", text: "נפתחה תביעה 261200030296. מספר רישוי 294-24-804" }), store, opts);
    expect(store.emails[0]).toMatchObject({ claim_id: OTHER_CLAIM, match_method: "plate_insurer" });
    expect(store.savedNumbers).toEqual([]);
  });

  it("saves the number from an insurer reply filed by subject, not from someone else's", async () => {
    const insurer = fakeStore();
    await ingestInbound(email({ text: "מס' תביעה: 7426000030052" }), insurer, opts);
    expect(insurer.savedNumbers).toEqual([{ claimId: CLAIM, value: "7426000030052", emailId: "email-1" }]);

    const client = fakeStore();
    await ingestInbound(email({ from: "client@gmail.com", text: "מס' תביעה: 7426000030052" }), client, opts);
    expect(client.savedNumbers).toEqual([]);
  });

  it("stores the message even when saving the number fails", async () => {
    const store = fakeStore({ saveStatedClaimNumber: async () => { throw new Error("db down"); } });
    store.plates["agent-cohen"] = [{ claimId: CLAIM, plates: ["29424804"], domains: ["fnx.co.il"] }];
    await expect(ingestInbound(first(), store, opts)).resolves.toMatchObject({ outcome: "stored", claimId: CLAIM });
  });
});
