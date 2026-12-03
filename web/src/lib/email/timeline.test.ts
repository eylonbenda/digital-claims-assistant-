import { describe, expect, it } from "vitest";
import type { EmailRow } from "./load";
import { buildTimeline, timelineKeys, type TimelineEvent, type TimelineItem } from "./timeline";

const NOW = new Date("2026-11-28T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const sent = { handlingEffective: "sent" as const, closed: false };

let seq = 0;
function mail(over: Partial<EmailRow> & { received_at: string }): EmailRow {
  return {
    id: `e${++seq}`, kind: "insurer", direction: "inbound", delivery_failed: false,
    from_addr: "dana@fnx.co.il", to_addrs: ["x@in.opentik.co.il"], subject: "", text_body: "",
    attachments_dropped: false, cc_addrs: [], handled_at: null, handled_as: null, forward_status: null, message_id: null, reply_to: null, references: null, match_method: "subject_id",
    attachments: [], ...over,
  };
}
const outbound = (at: string) => mail({ direction: "outbound", received_at: at, match_method: null });
const ev = (type: TimelineEvent["type"], at: string, payload: TimelineEvent["payload_json"] = null): TimelineEvent => ({
  type, created_at: at, payload_json: payload,
});
const kinds = (items: TimelineItem[]) =>
  items.map((i) => (i.kind === "gap" ? `gap:${i.days}${i.waiting ? "w" : ""}` : i.kind === "status" ? `status:${i.to}` : i.kind === "redirect" ? `redirect:${i.to}` : `email:${i.email.direction}`));

describe("buildTimeline", () => {
  it("orders emails (given newest-first) and status events oldest to newest", () => {
    const emails = [mail({ received_at: day(1) }), outbound(day(2))];
    const events = [ev("submission_confirmed", day(2)), ev("handling_changed", day(1), { to: "docs_requested", note: "רישיון" })];
    const { items } = buildTimeline(emails, events, { now: NOW, claim: { handlingEffective: "docs_requested", closed: false } });
    expect(kinds(items)).toEqual(["email:outbound", "status:sent", "email:inbound", "status:docs_requested"]);
    expect(items[3]).toMatchObject({ kind: "status", note: "רישיון" });
  });

  it("leaves out a status set from an email on the list — its bubble already tells it", () => {
    const asked = mail({ received_at: day(2), text_body: "שלום רב\nחסר רישיון רכב" });
    const reply = mail({ received_at: day(1), kind: "business", subject: "[OpenTik] RE: הודעה" });
    const events = [
      ev("submission_confirmed", day(3)),
      ev("handling_changed", day(0), { to: "docs_requested", note: "שלום רב\nחסר רישיון רכב", email_id: asked.id }),
    ];
    const { items } = buildTimeline([reply, asked], events, {
      now: NOW, claim: { handlingEffective: "docs_requested", closed: false },
    });
    expect(kinds(items)).toEqual(["status:sent", "email:inbound", "email:inbound"]);
  });

  it("keeps a status whose email is not on the list, and one set by hand", () => {
    const events = [
      ev("handling_changed", day(2), { to: "docs_requested", email_id: "gone" }),
      ev("handling_changed", day(1), { to: "sent", note: "נשלח בפקס" }),
    ];
    const { items } = buildTimeline([], events, { now: NOW, claim: sent });
    expect(kinds(items)).toEqual(["status:docs_requested", "status:sent"]);
  });

  it("marks a gap of 3+ days between neighbours, not a shorter one", () => {
    const { items } = buildTimeline([mail({ received_at: day(1) }), outbound(day(7))], [], { now: NOW, claim: sent });
    expect(kinds(items)).toEqual(["email:outbound", "gap:6", "email:inbound"]);
    const short = buildTimeline([mail({ received_at: day(1) }), outbound(day(3))], [], { now: NOW, claim: sent });
    expect(kinds(short.items)).toEqual(["email:outbound", "email:inbound"]);
  });

  it("ends with a waiting gap while the insurer has not answered", () => {
    const { items } = buildTimeline([outbound(day(5))], [], { now: NOW, claim: sent });
    expect(kinds(items)).toEqual(["email:outbound", "gap:5w"]);
  });

  it("no waiting gap when the last word is the insurer's", () => {
    const { items } = buildTimeline([mail({ received_at: day(4) }), outbound(day(5))], [], { now: NOW, claim: sent });
    expect(kinds(items)).toEqual(["email:outbound", "email:inbound"]);
  });

  it("an automatic reply does not count as an answer", () => {
    // An auto-ack lands minutes after the send.
    const ack = mail({ received_at: new Date(Date.parse(day(5)) + 120_000).toISOString(), match_method: "auto_ack" });
    const { items } = buildTimeline([ack, outbound(day(5))], [], { now: NOW, claim: sent });
    expect(kinds(items)).toEqual(["email:outbound", "email:inbound", "gap:5w"]);
    expect(items[1]).toMatchObject({ auto: true, pending: false });
  });

  it("no waiting gap on a closed or never-sent claim", () => {
    expect(kinds(buildTimeline([outbound(day(5))], [], { now: NOW, claim: { handlingEffective: "paid", closed: true } }).items)).toEqual(["email:outbound"]);
    expect(kinds(buildTimeline([outbound(day(5))], [], { now: NOW, claim: { handlingEffective: null, closed: false } }).items)).toEqual(["email:outbound"]);
  });

  it("works for a legacy sent claim with no status events", () => {
    const { items } = buildTimeline([outbound(day(10))], [], { now: NOW, claim: sent });
    expect(kinds(items)).toEqual(["email:outbound", "gap:10w"]);
  });

  it("counts only pending emails", () => {
    const r = buildTimeline(
      [mail({ received_at: day(1) }), mail({ received_at: day(2), handled_at: day(1), handled_as: "none" }), outbound(day(3))],
      [], { now: NOW, claim: sent },
    );
    expect(r.pendingCount).toBe(1);
    expect(r.items.find((i) => i.kind === "email" && i.pending)).toBeDefined();
  });

  it("pre-015 fallback (everything handled) shows nothing pending", () => {
    const r = buildTimeline([mail({ received_at: day(1), handled_at: day(1) })], [], { now: NOW, claim: sent });
    expect(r.pendingCount).toBe(0);
  });

  it("collapses a long history to the last 6 entries, never starting on a gap", () => {
    // 10 emails, 4 days apart, oldest first after sorting → gaps between all of them.
    const emails = Array.from({ length: 10 }, (_, i) => mail({ received_at: day(40 - i * 4), handled_at: day(1), handled_as: "none" }));
    const r = buildTimeline(emails, [], { now: NOW, claim: sent });
    const visible = r.items.slice(r.hiddenCount);
    expect(visible[0].kind).toBe("email");
    expect(visible.filter((i) => i.kind === "email")).toHaveLength(6);
    expect(buildTimeline(emails, [], { now: NOW, claim: sent, expandAll: true }).hiddenCount).toBe(0);
  });

  it("does not collapse 8 entries or fewer", () => {
    const emails = Array.from({ length: 8 }, (_, i) => mail({ received_at: day(9 - i) }));
    expect(buildTimeline(emails, [], { now: NOW, claim: sent }).hiddenCount).toBe(0);
  });

  it("skips a status event with an unknown target", () => {
    const { items } = buildTimeline([], [ev("handling_changed", day(1), { to: "bogus" })], { now: NOW, claim: sent });
    expect(items).toEqual([]);
  });

  it("never collapses a pending email out of view", () => {
    const pending = mail({ received_at: day(40) });
    const later = Array.from({ length: 9 }, (_, i) => outbound(day(30 - i)));
    const r = buildTimeline([pending, ...later], [], { now: NOW, claim: sent });
    const visible = r.items.slice(r.hiddenCount);
    expect(visible.some((i) => i.kind === "email" && i.pending)).toBe(true);
    expect(visible[0].kind).toBe("email");
  });
});

describe("buildTimeline — the business's own replies", () => {
  it("are ours: not pending, and the wait for the insurer goes on", () => {
    const own = mail({ received_at: day(4), kind: "business", from_addr: "office@garage.co.il", subject: "[OpenTik] RE: תביעה" });
    const r = buildTimeline([own, outbound(day(6))], [], { now: NOW, claim: sent });
    expect(r.pendingCount).toBe(0);
    expect(r.items[1]).toMatchObject({ kind: "email", ours: true, pending: false });
    expect(kinds(r.items)).toEqual(["email:outbound", "email:inbound", "gap:4w"]);
  });
});

describe("timelineKeys", () => {
  it("keys emails by id and gaps by the next item, independent of position", () => {
    const a = mail({ received_at: day(1) });
    const b = outbound(day(8));
    const { items } = buildTimeline([a, b], [], { now: NOW, claim: sent });
    expect(timelineKeys(items)).toEqual([`email-${b.id}`, `gap-before-email-${a.id}`, `email-${a.id}`]);
    // A new leading email shifts every index but not the existing keys.
    const c = outbound(day(9));
    const more = buildTimeline([a, b, c], [], { now: NOW, claim: sent });
    const keys = timelineKeys(more.items);
    expect(keys).toContain(`email-${a.id}`);
    expect(keys.indexOf(`email-${a.id}`)).not.toBe(items.findIndex((i) => i.kind === "email" && i.email.id === a.id));
  });

  it("keeps status keys unique and ends a trailing gap distinctly", () => {
    const events = [ev("handling_changed", day(5), { to: "docs_requested" }), ev("handling_changed", day(5), { to: "docs_requested" })];
    const { items } = buildTimeline([], events, { now: NOW, claim: sent });
    const keys = timelineKeys(items);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.some((k) => k === "gap-end")).toBe(true);
  });
});

describe("buildTimeline — insurer redirect", () => {
  it("shows the move between insurers by label, after the wrong insurer's reply", () => {
    const emails = [outbound(day(4)), mail({ received_at: day(2) })];
    const events = [
      ev("submission_confirmed", day(4)),
      ev("insurer_redirected", day(1), { from_insurer: "hachshara", to_insurer: "shlomo", note: "לא מבוטח" }),
    ];
    const { items } = buildTimeline(emails, events, { now: NOW, claim: { handlingEffective: null, closed: false } });
    expect(kinds(items)).toEqual(["email:outbound", "status:sent", "email:inbound", "redirect:שלמה"]);
    const r = items.at(-1);
    expect(r).toMatchObject({ kind: "redirect", from: "הכשרה", note: "לא מבוטח" });
    expect(new Set(timelineKeys(items)).size).toBe(items.length);
  });

  it("drops a redirect event without a target insurer", () => {
    const { items } = buildTimeline([], [ev("insurer_redirected", day(1), { from_insurer: "harel" })], {
      now: NOW, claim: { handlingEffective: null, closed: false },
    });
    expect(items).toEqual([]);
  });
});
