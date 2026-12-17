import { describe, expect, it } from "vitest";
import {
  computeMonthlyReport, STUCK_SHOWN,
  type ActivityEvent, type ReportClaim, type ReportEvent,
} from "./monthly";

// Mid-December, Israel time. Months: Dec = current, Nov = previous.
const NOW = new Date("2026-12-17T10:00:00Z");
const at = (iso: string) => `${iso}T10:00:00Z`;

let seq = 0;
function claim(over: Partial<ReportClaim> = {}): ReportClaim {
  seq += 1;
  return {
    id: `c${seq}`, client_name: `לקוח ${seq}`, claim_type: "third_party_settlement",
    status: "in_progress", created_at: at("2026-12-01"), submitted_at: null, closed_at: null,
    handling_effective: null, handling_changed_at: null, intake_pending: false,
    ...over,
  };
}
const tick = (id: string, key: string, day: string, done = true): ReportEvent => ({
  claim_id: id, type: "milestone_ticked", payload_json: { key, done }, created_at: at(day),
});
const sent = (id: string, day: string): ReportEvent => ({
  claim_id: id, type: "submission_confirmed", payload_json: {}, created_at: at(day),
});
const handling = (id: string, to: string, day: string): ReportEvent => ({
  claim_id: id, type: "handling_changed", payload_json: { from: "sent", to }, created_at: at(day),
});
const act = (id: string, day: string): ActivityEvent => ({ claim_id: id, created_at: at(day) });

describe("computeMonthlyReport — work that came in", () => {
  it("counts cars in by the car_at_garage tick, this month against last", () => {
    const a = claim(), b = claim(), c = claim(), d = claim();
    const r = computeMonthlyReport([a, b, c, d], [
      tick(a.id, "car_at_garage", "2026-12-03"),
      tick(b.id, "car_at_garage", "2026-12-10"),
      tick(c.id, "car_at_garage", "2026-11-20"),
      // Un-ticked: no longer in.
      tick(d.id, "car_at_garage", "2026-12-04"),
      tick(d.id, "car_at_garage", "2026-12-05", false),
    ], [], "2026-12", NOW);
    expect(r.current.carsIn).toBe(2);
    expect(r.previous.carsIn).toBe(1);
  });

  it("counts claims opened by track and leaves yard captures out", () => {
    const r = computeMonthlyReport([
      claim({ claim_type: "own_policy" }),
      claim({ claim_type: "own_policy" }),
      claim({ claim_type: "third_party_settlement" }),
      claim({ claim_type: "unknown", intake_pending: true }),
      claim({ created_at: at("2026-11-12") }),
    ], [], [], "2026-12", NOW);
    expect(r.current.opened).toEqual({ total: 3, byTrack: { own_policy: 2, third_party_settlement: 1 } });
    expect(r.previous.opened.total).toBe(1);
  });

  it("flags claims sent this month that never got a car-in tick", () => {
    const a = claim(), b = claim();
    const r = computeMonthlyReport([a, b], [
      sent(a.id, "2026-12-05"), tick(a.id, "car_at_garage", "2026-12-02"),
      sent(b.id, "2026-12-06"),
    ], [], "2026-12", NOW);
    expect(r.current.sentWithoutCarIn).toBe(1);
  });
});

describe("computeMonthlyReport — how long it takes", () => {
  it("measures open → sent over claims sent in the month, hidden under 3", () => {
    const cs = [claim({ created_at: at("2026-12-01") }), claim({ created_at: at("2026-12-01") })];
    const two = computeMonthlyReport(cs, [sent(cs[0].id, "2026-12-03"), sent(cs[1].id, "2026-12-05")], [], "2026-12", NOW);
    expect(two.current.toRequest).toEqual({ median: null, n: 2 });

    const c3 = claim({ created_at: at("2026-12-01") });
    const three = computeMonthlyReport([...cs, c3], [
      sent(cs[0].id, "2026-12-03"), sent(cs[1].id, "2026-12-05"), sent(c3.id, "2026-12-11"),
    ], [], "2026-12", NOW);
    expect(three.current.toRequest).toEqual({ median: 4, n: 3 });
  });

  it("dates approval from route_approved, else from the first approving handling change", () => {
    const settle = claim({ claim_type: "third_party_settlement" });
    const own = claim({ claim_type: "own_policy" });
    const paidDirect = claim({ claim_type: "own_policy" });
    const r = computeMonthlyReport([settle, own, paidDirect], [
      sent(settle.id, "2026-12-01"), tick(settle.id, "route_approved", "2026-12-03"),
      handling(settle.id, "approved_awaiting_payment", "2026-12-09"),
      sent(own.id, "2026-12-02"), handling(own.id, "docs_requested", "2026-12-04"),
      handling(own.id, "approved_awaiting_payment", "2026-12-08"),
      sent(paidDirect.id, "2026-12-01"), handling(paidDirect.id, "paid", "2026-12-11"),
    ], [], "2026-12", NOW);
    // 2, 6 and 10 days.
    expect(r.current.toApproval).toEqual({ median: 6, n: 3 });
  });

  it("measures car in → paid, falling back to closed_at on a closed claim", () => {
    const a = claim(), b = claim(), c = claim({ status: "closed", closed_at: at("2026-12-12") });
    const noCar = claim({ status: "closed", closed_at: at("2026-12-12") });
    const r = computeMonthlyReport([a, b, c, noCar], [
      tick(a.id, "car_at_garage", "2026-11-25"), handling(a.id, "paid", "2026-12-05"),
      tick(b.id, "car_at_garage", "2026-12-01"), handling(b.id, "paid", "2026-12-04"),
      tick(c.id, "car_at_garage", "2026-12-02"),
    ], [], "2026-12", NOW);
    // 10, 3 and 10 days; the claim with no car-in tick is left out.
    expect(r.current.carInToClose).toEqual({ median: 10, n: 3 });
  });
});

describe("computeMonthlyReport — stuck claims", () => {
  it("lists open claims still for more than 7 days, longest first, with their stage", () => {
    const old = claim({ created_at: at("2026-11-20") });
    const moving = claim({ created_at: at("2026-11-20") });
    const atInsurer = claim({
      created_at: at("2026-11-01"), submitted_at: at("2026-11-02"),
      handling_effective: "docs_requested", handling_changed_at: at("2026-12-01"),
    });
    const fresh = claim({ created_at: at("2026-12-14") });
    const done = claim({ created_at: at("2026-10-01"), status: "closed", closed_at: at("2026-10-20") });
    const yard = claim({ created_at: at("2026-11-01"), intake_pending: true });
    const r = computeMonthlyReport(
      [old, moving, atInsurer, fresh, done, yard], [],
      [act(moving.id, "2026-12-15")], "2026-12", NOW,
    );
    expect(r.stuck.total).toBe(2);
    expect(r.stuck.rows.map((x) => x.id)).toEqual([old.id, atInsurer.id]);
    expect(r.stuck.rows[0]).toMatchObject({ days: 27, stage: "with_client", beyondWindow: false });
    expect(r.stuck.rows[1]).toMatchObject({ days: 16, stage: "sent", handling: "docs_requested" });
    expect(r.stuck.byStage).toEqual({ with_client: 1, sent: 1 });
  });

  it("says 'over the window' when nothing moved in it", () => {
    const ancient = claim({ created_at: at("2026-08-01") });
    const r = computeMonthlyReport([ancient], [], [], "2026-12", NOW);
    expect(r.stuck.rows[0].beyondWindow).toBe(true);
  });

  it("caps the list but keeps the total", () => {
    const many = Array.from({ length: STUCK_SHOWN + 3 }, () => claim({ created_at: at("2026-11-01") }));
    const r = computeMonthlyReport(many, [], [], "2026-12", NOW);
    expect(r.stuck.total).toBe(STUCK_SHOWN + 3);
    expect(r.stuck.rows).toHaveLength(STUCK_SHOWN);
  });

  it("shows no stuck list for a past month", () => {
    const r = computeMonthlyReport([claim({ created_at: at("2026-10-01") })], [], [], "2026-11", NOW);
    expect(r.isCurrent).toBe(false);
    expect(r.stuck.total).toBe(0);
  });
});

describe("computeMonthlyReport — client self-completion", () => {
  it("rates submitted against every link opened in the month", () => {
    const r = computeMonthlyReport([
      claim({ submitted_at: at("2026-12-02") }),
      claim({ submitted_at: at("2026-12-03") }),
      claim(),
      claim({ created_at: at("2026-11-10"), submitted_at: at("2026-11-11") }),
    ], [], [], "2026-12", NOW);
    expect(r.current.selfCompletion).toEqual({ links: 3, completed: 2 });
    expect(r.previous.selfCompletion).toEqual({ links: 1, completed: 1 });
  });
});
