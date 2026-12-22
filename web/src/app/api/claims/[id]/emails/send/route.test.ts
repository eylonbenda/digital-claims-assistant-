import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMAIL_COPY } from "@/lib/email/copy";
import { SEND_ERROR } from "@/lib/email/send";

type Filter = unknown[];
type Read = (table: string, filters: Filter[]) => { data: unknown; error?: unknown };
type Call = { table: string; op: "insert" | "update"; payload: unknown; filters: Filter[] };

let user: { id: string } | null;
let claim: Record<string, unknown> | null;
let agent: Record<string, unknown> | null;
let emails: Record<string, unknown>[] | null;
let docs: Record<string, unknown>[];
let confirmed: string[];
let sentEvents: { key: string; claim_id: string; created_at: string }[]; // email_sent events
let source: Record<string, unknown> | null;
let calls: Call[];
let downloads: string[];
let outboundInsertError: unknown;
let docReads: Filter[][]; // the filters of each claim_documents read

const sendEmail = vi.fn();
const applyHandlingPlan = vi.fn();
const reportError = vi.fn();

// A query builder that records its filters and resolves through `read`.
function builder(table: string, read: Read) {
  const filters: Filter[] = [];
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "neq", "in", "is", "gte", "order", "limit"]) {
    q[m] = (...args: unknown[]) => (filters.push([m, ...args]), q);
  }
  q.maybeSingle = async () => read(table, filters);
  q.single = async () => read(table, filters);
  q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(read(table, filters)).then(resolve);
  return q;
}
const has = (filters: Filter[], ...f: unknown[]) =>
  filters.some((x) => f.every((v, i) => JSON.stringify(x[i]) === JSON.stringify(v)));

const userRead: Read = (table, filters) => {
  if (table === "claims") return { data: claim };
  if (table === "agents") return { data: agent, error: null };
  // Rows are filtered only by the filters the route actually applied: a missing claim
  // filter or time window shows up as a wrong answer, not a silent pass.
  const eqOf = (col: string) => filters.find((f) => f[0] === "eq" && f[1] === col)?.[2];
  if (table === "claim_documents") {
    docReads.push(filters);
    const ids = filters.find((f) => f[0] === "in")?.[2] as string[] | undefined;
    const claimId = eqOf("claim_id");
    const activeOnly = has(filters, "is", "superseded_at", null);
    const rows = docs.filter(
      (d) => (claimId === undefined || d.claim_id === claimId) && (!activeOnly || !d.superseded_at),
    );
    return { data: ids ? rows.filter((d) => ids.includes(d.id as string)) : rows, error: null };
  }
  if (table === "claim_events") {
    if (has(filters, "eq", "type", "submission_confirmed")) {
      return { data: confirmed.map((recipient) => ({ payload_json: { recipient } })), error: null };
    }
    if (has(filters, "eq", "type", "email_sent")) {
      const key = eqOf("payload_json->>idempotency_key");
      const claimId = eqOf("claim_id");
      const since = filters.find((f) => f[0] === "gte" && f[1] === "created_at")?.[2] as string | undefined;
      const hit = sentEvents.filter(
        (e) => e.key === key && (claimId === undefined || e.claim_id === claimId) && (!since || e.created_at >= since),
      );
      return { data: hit.map(() => ({ id: "ev1" })), error: null };
    }
  }
  return { data: null, error: null };
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user } }) },
    from: (table: string) => builder(table, userRead),
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    storage: {
      from: () => ({
        download: async (path: string) => {
          downloads.push(path);
          return { data: new Blob([new Uint8Array(500)]), error: null };
        },
      }),
    },
    from: (table: string) => {
      const call: Call = { table, op: "insert", payload: null, filters: [] };
      const q = builder(table, () =>
        table === "claim_emails" && call.op === "insert"
          ? outboundInsertError
            ? { data: null, error: outboundInsertError }
            : { data: { id: "out1" }, error: null }
          : { data: null, error: null, count: 1 } as { data: unknown; error: unknown },
      );
      q.insert = (payload: unknown) => {
        Object.assign(call, { op: "insert", payload });
        calls.push(call);
        return q;
      };
      q.update = (payload: unknown) => {
        Object.assign(call, { op: "update", payload });
        calls.push(call);
        return q;
      };
      // Record the filters on the call too.
      for (const m of ["eq", "neq", "is"]) {
        const inner = q[m] as (...a: unknown[]) => unknown;
        q[m] = (...args: unknown[]) => (call.filters.push([m, ...args]), inner(...args));
      }
      return q;
    },
  }),
}));
vi.mock("@/lib/email/load", () => ({ loadClaimEmails: async () => emails }));
vi.mock("@/lib/submission/build", () => ({
  loadSubmissionSource: async () => source,
  buildSubmission: (src: { submission: unknown }) => ({ checklist: [], submission: src.submission }),
}));
vi.mock("@/lib/email/provider", () => ({ sendEmail, DuplicateSendError: class extends Error {} }));
vi.mock("@/lib/handling/persist", () => ({ applyHandlingPlan }));
vi.mock("@/lib/observability/report", () => ({
  reportError,
  serverError: async () => Response.json({ error: "server" }, { status: 500 }),
}));

const ENV = { EMAIL_PROVIDER_API_KEY: "k", EMAIL_WEBHOOK_SECRET: "s", EMAIL_INBOUND_DOMAIN: "in.example.com" };

const INSURER_MAIL = {
  id: "e1", direction: "inbound", kind: "insurer", from_addr: "Shlomo <hesder@fnx.co.il>",
  reply_to: null, to_addrs: ["cohen@in.example.com"], subject: "[OpenTik] רכב 12345678",
  message_id: "<abc@fnx.co.il>", references: ["<root@fnx.co.il>"], handled_at: null, handled_as: null,
};
const OUR_SEND = {
  id: "o0", direction: "outbound", kind: "business", from_addr: "cohen@in.example.com",
  reply_to: null, to_addrs: ["claims@fnx.co.il"], subject: "תביעה", message_id: null, references: null,
};

const REPLY = { replyTo: "e1", body: "שלום, מצורף.", documentIds: ["d1"], idempotencyKey: "key-0001-abcd", confirmed: true };

async function post(body: unknown = REPLY) {
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/api/claims/c1/emails/send", { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: "c1" }) },
  );
}
const of = (table: string, op?: Call["op"]) => calls.filter((c) => c.table === table && (!op || c.op === op));

describe("POST /api/claims/[id]/emails/send", () => {
  beforeEach(() => {
    Object.assign(process.env, ENV);
    user = { id: "u1" };
    claim = {
      id: "c1", handling_status: "sent", checklist_state: {}, claim_type: "third_party_report",
      status: "submitted", summary_json: {},
    };
    agent = { id: "a1", name: "מוסך כהן", claims_mailbox: "claims@garage.co.il", inbound_alias: "cohen" };
    emails = [INSURER_MAIL, OUR_SEND];
    docs = [
      { id: "d1", claim_id: "c1", type: "appraiser_report", storage_path: "docs/c1/a.PDF", mime: "application/pdf" },
      { id: "dX", claim_id: "c2", type: "appraiser_report", storage_path: "docs/c2/x.pdf", mime: null },
    ];
    confirmed = ["claims@fnx.co.il"];
    sentEvents = [];
    docReads = [];
    source = { submission: { subject: "תביעת צד ג׳ — דנה כהן [1a2b3c4d]" } };
    calls = [];
    downloads = [];
    outboundInsertError = null;
    for (const fn of [sendEmail, applyHandlingPlan, reportError]) fn.mockReset();
    sendEmail.mockResolvedValue({ providerId: "prov-9" });
    applyHandlingPlan.mockResolvedValue({ ok: true, status: "submitted" });
  });
  afterEach(() => {
    for (const key of Object.keys(ENV)) delete process.env[key];
  });

  it("refuses an unauthenticated request", async () => {
    user = null;
    expect((await post()).status).toBe(401);
  });

  it("needs confirmed: true and an idempotency key", async () => {
    expect((await post({ ...REPLY, confirmed: undefined })).status).toBe(400);
    expect((await post({ ...REPLY, idempotencyKey: undefined })).status).toBe(400);
    expect((await post({ ...REPLY, idempotencyKey: 7 })).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("sends a reply to the sender, threaded, records it and marks the email replied", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, emailId: "out1", completions: "not_requested" });

    const sent = sendEmail.mock.calls[0][1];
    expect(sent.to).toBe("hesder@fnx.co.il");
    expect(sent.subject).toBe("RE: רכב 12345678 — c1");
    expect(sent.headers["In-Reply-To"]).toBe("<abc@fnx.co.il>");
    expect(sent.headers["References"]).toBe("<root@fnx.co.il> <abc@fnx.co.il>");
    expect(sent.headers["Message-ID"]).toMatch(/^<[0-9a-f-]{36}@in\.example\.com>$/);
    expect(sent.attachments.map((a: { filename: string }) => a.filename)).toEqual(["דוח שמאי.pdf"]);
    expect(sent.idempotencyKey).toContain("key-0001-abcd");

    const row = of("claim_emails", "insert")[0].payload as Record<string, unknown>;
    expect(row).toMatchObject({
      agent_id: "a1", claim_id: "c1", direction: "outbound", kind: "business", provider_id: "prov-9",
      message_id: sent.headers["Message-ID"], in_reply_to: "<abc@fnx.co.il>",
      from_addr: "cohen@in.example.com", to_addrs: ["hesder@fnx.co.il"], cc_addrs: ["claims@garage.co.il"],
      subject: "RE: רכב 12345678 — c1", text_body: "שלום, מצורף.",
    });
    expect(of("claim_email_attachments", "insert")[0].payload).toEqual([
      { email_id: "out1", filename: "דוח שמאי.pdf", mime: "application/pdf", size_bytes: 500, storage_path: "docs/c1/a.PDF" },
    ]);
    expect(of("claim_events", "insert")[0].payload).toEqual({
      claim_id: "c1", type: "email_sent", payload_json: { idempotency_key: "key-0001-abcd", email_id: "out1" },
    });

    const handled = of("claim_emails", "update")[0];
    expect(handled.payload).toMatchObject({ handled_as: "replied" });
    expect(handled.filters).toContainEqual(["eq", "id", "e1"]);
    expect(handled.filters).toContainEqual(["is", "handled_at", null]);
  });

  it("replies to the Reply-To address when the insurer set one", async () => {
    emails = [{ ...INSURER_MAIL, reply_to: "Desk <desk@fnx.co.il>" }, OUR_SEND];
    expect((await post()).status).toBe(200);
    expect(sendEmail.mock.calls[0][1].to).toBe("desk@fnx.co.il");
  });

  it("sends a new email with the submission subject to an address on the claim", async () => {
    const res = await post({ recipient: "Claims@FNX.co.il", body: "עדכון", documentIds: [], idempotencyKey: "key-0002-abcd", confirmed: true });
    expect(res.status).toBe(200);
    const sent = sendEmail.mock.calls[0][1];
    expect(sent.to).toBe("claims@fnx.co.il");
    expect(sent.subject).toBe("תביעת צד ג׳ — דנה כהן [1a2b3c4d]");
    expect(sent.headers["In-Reply-To"]).toBeUndefined();
    expect(of("claim_emails", "update")).toEqual([]);
  });

  it("refuses a new email to an address not on the claim, without sending", async () => {
    const res = await post({ recipient: "someone@example.com", body: "x", documentIds: [], idempotencyKey: "key-0003-abcd", confirmed: true });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(EMAIL_COPY.recipientNotOnClaim);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("refuses a new email when the claim has no submission", async () => {
    source = { submission: null };
    const res = await post({ recipient: "claims@fnx.co.il", body: "x", documentIds: [], idempotencyKey: "key-0004-abcd", confirmed: true });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(SEND_ERROR.noSubmission);
  });

  it("refuses a document from another claim: nothing downloaded or sent", async () => {
    const res = await post({ ...REPLY, documentIds: ["d1", "dX"] });
    expect(res.status).toBe(400);
    expect(downloads).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 404 for a replyTo email that is not on this claim", async () => {
    expect((await post({ ...REPLY, replyTo: "e-other" })).status).toBe(404);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 404 for a reply to our own or the business's mail", async () => {
    emails = [{ ...INSURER_MAIL, kind: "business" }, OUR_SEND];
    expect((await post()).status).toBe(404);
    expect((await post({ ...REPLY, replyTo: "o0" })).status).toBe(404);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 404 for a claim the user cannot see", async () => {
    claim = null;
    expect((await post()).status).toBe(404);
  });

  it("needs exactly one of replyTo and recipient", async () => {
    expect((await post({ ...REPLY, recipient: "claims@fnx.co.il" })).status).toBe(400);
    expect((await post({ ...REPLY, replyTo: undefined })).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("refuses a claim that was never sent", async () => {
    claim = { ...claim, handling_status: null, checklist_state: {} };
    const res = await post();
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(EMAIL_COPY.notSentYet);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 502 and records nothing when the send fails", async () => {
    sendEmail.mockRejectedValue(new Error("provider down"));
    const res = await post();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe(EMAIL_COPY.sendFailed);
    expect(calls).toEqual([]);
  });

  it("reports sent: true when the row cannot be recorded", async () => {
    outboundInsertError = { message: "boom" };
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: EMAIL_COPY.claimSendNotRecorded, sent: true });
  });

  it("applies docs_requested → sent when completions went out with files", async () => {
    claim = { ...claim, handling_status: "docs_requested" };
    const res = await post({ ...REPLY, completions: true });
    expect(res.status).toBe(200);
    expect((await res.json()).completions).toBe("applied");
    const [, , plan, opts] = applyHandlingPlan.mock.calls[0];
    expect(plan.update.handling_status).toBe("sent");
    expect(opts).toEqual({ emailId: null, where: "/api/claims/[id]/emails/send" });
  });

  it("leaves the status alone when the claim is not at docs_requested", async () => {
    const res = await post({ ...REPLY, completions: true });
    expect((await res.json()).completions).toBe("not_requested");
    expect(applyHandlingPlan).not.toHaveBeenCalled();
  });

  it("leaves the status alone without files", async () => {
    claim = { ...claim, handling_status: "docs_requested" };
    const res = await post({ ...REPLY, documentIds: [], completions: true });
    expect((await res.json()).completions).toBe("not_requested");
    expect(applyHandlingPlan).not.toHaveBeenCalled();
  });

  it("answers 200 with completions skipped when the transition lost a race", async () => {
    claim = { ...claim, handling_status: "docs_requested" };
    applyHandlingPlan.mockResolvedValue({ ok: false, conflict: true });
    const res = await post({ ...REPLY, completions: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, emailId: "out1", completions: "skipped" });
  });

  it("records a reminder and moves the open follow-up a week on", async () => {
    const before = Date.now();
    const res = await post({ ...REPLY, documentIds: [], nudge: true });
    expect(res.status).toBe(200);
    const ev = of("claim_events", "insert").find((c) => (c.payload as { type: string }).type === "insurer_nudged");
    expect(ev?.payload).toEqual({ claim_id: "c1", type: "insurer_nudged", payload_json: { email_id: "out1" } });
    const task = of("tasks", "update")[0];
    expect(task.filters).toEqual([["eq", "claim_id", "c1"], ["eq", "key", "follow_up_tp_insurer"], ["neq", "status", "done"]]);
    const due = Date.parse((task.payload as { due_at: string }).due_at);
    expect(due - before).toBeGreaterThanOrEqual(7 * 86_400_000 - 1000);
    expect(due - before).toBeLessThan(7 * 86_400_000 + 60_000);
  });

  it("leaves the follow-up alone where the next move is not the insurer's", async () => {
    claim = { ...claim!, handling_status: "docs_requested" };
    expect((await post({ ...REPLY, documentIds: [], nudge: true })).status).toBe(200);
    expect(of("claim_events", "insert").some((c) => (c.payload as { type: string }).type === "insurer_nudged")).toBe(true);
    expect(of("tasks")).toHaveLength(0);
  });

  it("an ordinary email is no reminder", async () => {
    expect((await post()).status).toBe(200);
    expect(of("claim_events", "insert").some((c) => (c.payload as { type: string }).type === "insurer_nudged")).toBe(false);
    expect(of("tasks")).toHaveLength(0);
  });

  it("refuses a nudge flag that is not a boolean", async () => {
    expect((await post({ ...REPLY, nudge: "yes" })).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 409 for an idempotency key already sent on this claim, without a second send", async () => {
    expect((await post()).status).toBe(200);
    const ev = of("claim_events", "insert")[0].payload as { claim_id: string; payload_json: { idempotency_key: string } };
    sentEvents = [{ key: ev.payload_json.idempotency_key, claim_id: ev.claim_id, created_at: new Date().toISOString() }];
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(EMAIL_COPY.duplicateSend);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("checks the key on this claim only, within the 10-minute window", async () => {
    const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
    sentEvents = [
      { key: "key-0001-abcd", claim_id: "c2", created_at: at(1000) },
      { key: "key-0001-abcd", claim_id: "c1", created_at: at(11 * 60 * 1000) },
    ];
    expect((await post()).status).toBe(200);
    sentEvents.push({ key: "key-0001-abcd", claim_id: "c1", created_at: at(9 * 60 * 1000) });
    expect((await post()).status).toBe(409);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("reads documents filtered to this claim", async () => {
    await post();
    // The fake answers by the filters applied; a doc of c2 would be found without this one.
    expect(docReads[0]).toContainEqual(["eq", "claim_id", "c1"]);
  });

  it("refuses a superseded document id", async () => {
    docs[0] = { ...docs[0], superseded_at: "2026-11-30T10:00:00Z" };
    const res = await post();
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(EMAIL_COPY.documentNotOnClaim);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 409 when the provider replays a send that is already recorded", async () => {
    // Past our 10-minute window Resend (24h) returns the original id: provider_id clashes.
    outboundInsertError = { code: "23505", message: "duplicate key value violates unique constraint" };
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(EMAIL_COPY.duplicateSend);
    expect(of("claim_events", "insert")).toEqual([]);
    expect(of("claim_emails", "update")).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("answers 409, not 'not sent', when the provider calls it a duplicate", async () => {
    const { DuplicateSendError } = await import("@/lib/email/provider");
    sendEmail.mockRejectedValue(new DuplicateSendError("dup"));
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(EMAIL_COPY.duplicateSend);
    expect(calls).toEqual([]);
  });

  it("derives the same Message-ID for a retry of the same key", async () => {
    await post();
    await post();
    expect(sendEmail.mock.calls[0][1].headers["Message-ID"]).toBe(sendEmail.mock.calls[1][1].headers["Message-ID"]);
  });
});
