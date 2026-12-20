// Pure aggregation behind /dashboard/overview/report — the garage owner's monthly
// report, version 1: no money, only what is already recorded (spec: "דוח חודשי
// לבעלים במוסך בהסדר"). The page loads the rows and passes `month` and `now`.
//
// Where each date comes from:
//   - car in      — the `car_at_garage` milestone tick (claim_events, since 2026-10-09)
//   - sent        — the latest `submission_confirmed` (on the settlement track this is
//                   the route-approval request, see sentMilestoneFor)
//   - approved    — the `route_approved` tick; otherwise the first handling change to
//                   approved / partial / paid at or after the send
//   - closed      — the latest handling change to paid; otherwise closed_at on a
//                   claim with status 'closed'
import { claimStage, type Stage } from "@/lib/dashboard/stage";
import { milestoneDates } from "@/lib/claims/milestone-dates";
import { stat, type Stat } from "./compute";
import { monthRange, shiftMonth, type MonthKey } from "./month";

const DAY_MS = 86_400_000;

// An open claim with no movement for more than this many days is "stuck".
export const STUCK_DAYS = 7;
export const STUCK_SHOWN = 10;
// How far back the page reads claim activity. Beyond it the report only says "at least".
export const ACTIVITY_WINDOW_DAYS = 60;

const APPROVED = new Set(["approved_awaiting_payment", "partial_paid", "paid"]);

export type ReportClaim = {
  id: string;
  client_name: string | null;
  claim_type: string;
  status: string;
  created_at: string;
  submitted_at: string | null;
  closed_at: string | null;
  // effectiveHandling() — the column, or the legacy milestone.
  handling_effective: string | null;
  handling_changed_at: string | null;
  // A car photographed in the yard that is not a claim yet (migration 023).
  intake_pending: boolean;
};

// claim_events rows of type milestone_ticked, submission_confirmed and handling_changed.
export type ReportEvent = { claim_id: string; type: string; payload_json: unknown; created_at: string };

// Any claim_events row in the activity window — only its time matters.
export type ActivityEvent = { claim_id: string; created_at: string };

export type Period = {
  carsIn: number;
  opened: { total: number; byTrack: Record<string, number> };
  // Medians in days.
  toRequest: Stat;
  toApproval: Stat;
  carInToClose: Stat;
  selfCompletion: { links: number; completed: number };
  // Claims sent this period with no "car in" tick — the car-in count misses them.
  sentWithoutCarIn: number;
};

export type StuckRow = {
  id: string;
  client_name: string | null;
  days: number;
  // Nothing moved in the whole activity window: still for over ACTIVITY_WINDOW_DAYS
  // days, and `days` (counted from the claim's own dates) may overstate it.
  beyondWindow: boolean;
  stage: Exclude<Stage, "closed">;
  handling: string | null;
};

export type MonthlyReport = {
  month: MonthKey;
  // The month still running: its figures run to `now`, and "stuck" is shown.
  isCurrent: boolean;
  current: Period;
  previous: Period;
  stuck: { total: number; byStage: Partial<Record<Exclude<Stage, "closed">, number>>; rows: StuckRow[] };
};

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

type Dates = {
  created: number | null;
  carIn: number | null;
  sent: number | null;
  approved: number | null;
  closed: number | null;
};

// One claim's milestones, from its own row and events.
export function claimDates(c: ReportClaim, events: ReportEvent[]): Dates {
  let sent: number | null = null;
  let paid: number | null = null;
  const approvals: number[] = [];
  for (const e of events) {
    const t = ms(e.created_at);
    if (t === null) continue;
    if (e.type === "submission_confirmed") {
      if (sent === null || t > sent) sent = t;
    } else if (e.type === "handling_changed") {
      const to = (e.payload_json as { to?: unknown } | null)?.to;
      if (typeof to !== "string") continue;
      if (APPROVED.has(to)) approvals.push(t);
      if (to === "paid" && (paid === null || t > paid)) paid = t;
    }
  }

  const ticks = milestoneDates(events);
  const carIn = ms(ticks.car_at_garage);
  const routeApproved = ms(ticks.route_approved);
  const fromHandling =
    approvals.filter((t) => sent === null || t >= sent).sort((a, b) => a - b)[0] ?? null;

  return {
    created: ms(c.created_at),
    carIn,
    sent,
    approved: routeApproved ?? fromHandling,
    closed: paid ?? (c.status === "closed" ? ms(c.closed_at) : null),
  };
}

const span = (a: number | null, b: number | null) =>
  a !== null && b !== null && b >= a ? (b - a) / DAY_MS : null;

function period(
  rows: { c: ReportClaim; d: Dates }[],
  from: number,
  to: number,
): Period {
  const inP = (t: number | null) => t !== null && t >= from && t < to;
  const byTrack: Record<string, number> = {};
  let opened = 0;
  let carsIn = 0;
  let sentWithoutCarIn = 0;
  const toRequest: number[] = [];
  const toApproval: number[] = [];
  const carInToClose: number[] = [];
  const selfCompletion = { links: 0, completed: 0 };

  for (const { c, d } of rows) {
    if (c.intake_pending) continue;
    if (inP(d.created)) {
      opened += 1;
      byTrack[c.claim_type] = (byTrack[c.claim_type] ?? 0) + 1;
      // Abandoned links are part of the denominator — that is the point of the rate.
      selfCompletion.links += 1;
      if (c.submitted_at) selfCompletion.completed += 1;
    }
    if (inP(d.carIn)) carsIn += 1;
    if (inP(d.sent)) {
      const s = span(d.created, d.sent);
      if (s !== null) toRequest.push(s);
      if (d.carIn === null) sentWithoutCarIn += 1;
    }
    if (inP(d.approved)) {
      const s = span(d.sent, d.approved);
      if (s !== null) toApproval.push(s);
    }
    if (inP(d.closed)) {
      const s = span(d.carIn, d.closed);
      if (s !== null) carInToClose.push(s);
    }
  }

  return {
    carsIn,
    opened: { total: opened, byTrack },
    toRequest: stat(toRequest),
    toApproval: stat(toApproval),
    carInToClose: stat(carInToClose),
    selfCompletion,
    sentWithoutCarIn,
  };
}

export function computeMonthlyReport(
  claims: ReportClaim[],
  events: ReportEvent[],
  activity: ActivityEvent[],
  month: MonthKey,
  now: Date,
): MonthlyReport {
  const nowMs = now.getTime();

  const eventsBy = new Map<string, ReportEvent[]>();
  for (const e of events) {
    const list = eventsBy.get(e.claim_id);
    if (list) list.push(e);
    else eventsBy.set(e.claim_id, [e]);
  }
  const lastActivity = new Map<string, number>();
  for (const a of activity) {
    const t = ms(a.created_at);
    if (t !== null && (lastActivity.get(a.claim_id) ?? -Infinity) < t) lastActivity.set(a.claim_id, t);
  }

  const rows = claims.map((c) => ({ c, d: claimDates(c, eventsBy.get(c.id) ?? []) }));

  const cur = monthRange(month);
  const prev = monthRange(shiftMonth(month, -1));
  const isCurrent = cur.start <= nowMs && nowMs < cur.end;

  // Stuck is a "right now" list — only meaningful while the month is running.
  const stuckRows: StuckRow[] = [];
  const byStage: MonthlyReport["stuck"]["byStage"] = {};
  if (isCurrent) {
    const windowStart = nowMs - ACTIVITY_WINDOW_DAYS * DAY_MS;
    for (const { c, d } of rows) {
      if (c.intake_pending) continue;
      const stage = claimStage({
        status: c.status, submitted_at: c.submitted_at, handling_effective: c.handling_effective,
      });
      if (stage === "closed") continue;
      const activityAt = lastActivity.get(c.id) ?? null;
      const moved = Math.max(
        ...[d.created, ms(c.submitted_at), ms(c.handling_changed_at), d.sent, activityAt].filter(
          (t): t is number => t !== null,
        ),
        -Infinity,
      );
      if (moved === -Infinity) continue;
      const days = Math.max(0, Math.floor((nowMs - moved) / DAY_MS));
      if (days <= STUCK_DAYS) continue;
      byStage[stage] = (byStage[stage] ?? 0) + 1;
      stuckRows.push({
        id: c.id,
        client_name: c.client_name,
        days,
        beyondWindow: activityAt === null && moved < windowStart,
        stage,
        handling: c.handling_effective,
      });
    }
    stuckRows.sort((a, b) => b.days - a.days);
  }

  return {
    month,
    isCurrent,
    current: period(rows, cur.start, Math.min(cur.end, nowMs + 1)),
    previous: period(rows, prev.start, prev.end),
    stuck: { total: stuckRows.length, byStage, rows: stuckRows.slice(0, STUCK_SHOWN) },
  };
}
