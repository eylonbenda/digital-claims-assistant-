import { describe, expect, test } from "vitest";
import { handlingOverdue, insurerOwesAnswer } from "./followup";

const NOW = new Date("2026-12-21T10:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

describe("insurerOwesAnswer", () => {
  test("a settlement insurer owes nothing once the route is approved", () => {
    expect(insurerOwesAnswer("sent", "third_party_settlement", { route_approved: true })).toBe(false);
    expect(insurerOwesAnswer("sent", "third_party_settlement", {})).toBe(true);
    expect(insurerOwesAnswer("sent", "own_policy", { route_approved: true })).toBe(true);
    expect(insurerOwesAnswer("rejected", "own_policy", {})).toBe(false);
    expect(insurerOwesAnswer(null, "own_policy", null)).toBe(false);
  });

  test("route approval settles only the approval request, not payment or appeal", () => {
    const owed = (status: "sent" | "approved_awaiting_payment" | "appeal") =>
      insurerOwesAnswer(status, "third_party_settlement", { route_approved: true });
    expect(owed("sent")).toBe(false);
    expect(owed("approved_awaiting_payment")).toBe(true);
    expect(owed("appeal")).toBe(true);
  });
});

describe("handlingOverdue", () => {
  const i = { tasks: [], changedAt: daysAgo(20), contactAts: [] as string[], now: NOW };

  test("14 days in a status is not overdue after a recent reminder or call", () => {
    expect(handlingOverdue(i)).toBe(true);
    expect(handlingOverdue({ ...i, contactAts: [daysAgo(3)] })).toBe(false);
    expect(handlingOverdue({ ...i, contactAts: [daysAgo(3)], tasks: [{ key: "follow_up_insurer", status: "todo", due_at: daysAgo(1) }] })).toBe(true);
  });

  test("unknown contacts (failed read) never make it overdue; a due task still does", () => {
    expect(handlingOverdue({ ...i, contactAts: null })).toBe(false);
    expect(handlingOverdue({ ...i, contactAts: null, tasks: [{ key: "follow_up_insurer", status: "todo", due_at: daysAgo(1) }] })).toBe(true);
  });

  test("an old contact does not reset it; done and unrelated tasks do not count", () => {
    expect(handlingOverdue({ ...i, contactAts: [daysAgo(15)] })).toBe(true);
    const fresh = { ...i, changedAt: daysAgo(2) };
    expect(handlingOverdue({ ...fresh, tasks: [{ key: "follow_up_insurer", status: "done", due_at: daysAgo(1) }] })).toBe(false);
    expect(handlingOverdue({ ...fresh, tasks: [{ key: "chase_appraiser", status: "todo", due_at: daysAgo(1) }] })).toBe(false);
    expect(handlingOverdue({ ...i, changedAt: null })).toBe(false);
  });
});
