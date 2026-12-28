import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { STAGE_LABEL, TRACK_LABEL } from "@/lib/dashboard/copy";
import { effectiveHandling } from "@/lib/handling/effective";
import { HANDLING_LABEL } from "@/lib/handling/copy";
import { isHandlingStatus } from "@/lib/handling/types";
import { MILESTONE_EVENT } from "@/lib/claims/milestone-dates";
import type { Stat } from "@/lib/overview/compute";
import { monthLabel, monthOf, parseMonth, shiftMonth } from "@/lib/overview/month";
import {
  ACTIVITY_WINDOW_DAYS, computeMonthlyReport,
  type ActivityEvent, type Period, type ReportClaim, type ReportEvent,
} from "@/lib/overview/monthly";
import { REPORT_COPY as R } from "@/lib/overview/report-copy";
import { OPEN_STAGES } from "@/lib/overview/compute";
import { ACCENT, CYCLE_COLOR, DEEMPHASIS, STAGE_COLOR, HBar, Meter, Swatch } from "../charts";
import { Card } from "../parts";
import { OverviewTabs } from "../OverviewTabs";

const DAY_MS = 86_400_000;
// PostgREST returns at most this many rows per request; event reads page through.
const PAGE = 1000;

async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) {
      console.error(`overview/report: ${what} read failed (${error.message})`);
      return out;
    }
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

// The garage owner's monthly report, version 1: what came in, how long each step
// takes and what is stuck — counts and days only, no money (spec "דוח חודשי לבעלים
// במוסך בהסדר"). Aggregation lives in lib/overview/monthly.ts.
export default async function MonthlyReportPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string | string[] }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const now = new Date();
  const thisMonth = monthOf(now);
  const asked = parseMonth((await searchParams).m);
  const month = asked && asked < thisMonth ? asked : thisMonth;

  // All RLS-scoped through the user's own client.
  const { data: claimRows } = await supabase
    .from("claims")
    .select(
      "id, client_name, status, claim_type, created_at, submitted_at, closed_at, handling_status, handling_status_changed_at, checklist_state",
    );

  // Yard captures (migration 023) are not claims yet. Best-effort: without the
  // column every row simply counts as a claim.
  const { data: pendingRows, error: pendingErr } = await supabase
    .from("claims")
    .select("id")
    .eq("intake_pending", true);
  if (pendingErr) {
    console.error(
      `overview/report: intake_pending read failed (${pendingErr.message}) — yard captures counted as claims. Check that migration 023_garage_intake.sql has been applied.`,
    );
  }
  const pending = new Set((pendingRows ?? []).map((r) => r.id as string));

  const events = await readAll<ReportEvent>(
    (from, to) =>
      supabase
        .from("claim_events")
        .select("claim_id, type, payload_json, created_at")
        .in("type", [MILESTONE_EVENT, "submission_confirmed", "handling_changed"])
        .order("created_at", { ascending: true })
        .range(from, to),
    "milestone events",
  );

  const activitySince = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * DAY_MS).toISOString();
  const activity = await readAll<ActivityEvent>(
    (from, to) =>
      supabase
        .from("claim_events")
        .select("claim_id, created_at")
        .gte("created_at", activitySince)
        .order("created_at", { ascending: true })
        .range(from, to),
    "activity",
  );

  const claims: ReportClaim[] = (claimRows ?? []).map((c) => ({
    id: c.id,
    client_name: c.client_name,
    claim_type: c.claim_type,
    status: c.status,
    created_at: c.created_at,
    submitted_at: c.submitted_at,
    closed_at: c.closed_at,
    handling_effective: effectiveHandling(
      c.handling_status,
      (c.checklist_state as Record<string, boolean> | null) ?? {},
      c.claim_type,
    ),
    handling_changed_at: c.handling_status_changed_at,
    intake_pending: pending.has(c.id),
  }));

  const r = computeMonthlyReport(claims, events, activity, month, now);
  const cur = r.current;
  const prev = r.previous;
  const label = `${monthLabel(month)}${r.isCurrent ? ` (${R.untilToday})` : ""}`;
  const tracks = Object.entries(cur.opened.byTrack).sort((a, b) => b[1] - a[1]);
  const rate = (p: Period) =>
    p.selfCompletion.links ? Math.round((p.selfCompletion.completed / p.selfCompletion.links) * 100) : null;
  const curRate = rate(cur);
  const prevRate = rate(prev);

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-extrabold text-ink">{R.title}</h1>
        <p className="mt-1 text-sm text-muted">{R.subtitle}</p>
      </div>

      <OverviewTabs active="monthly" />

      <div className="flex items-center justify-between gap-3">
        <Link
          href={`/dashboard/overview/report?m=${shiftMonth(month, -1)}`}
          className="rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-600 hover:border-brand hover:text-brand"
        >
          → {R.prevMonth}
        </Link>
        <h2 className="text-lg font-bold text-ink">{label}</h2>
        {r.isCurrent ? (
          <span className="w-[6.5rem]" aria-hidden="true" />
        ) : (
          <Link
            href={`/dashboard/overview/report?m=${shiftMonth(month, 1)}`}
            className="rounded-lg border border-zinc-200 px-3 py-1.5 text-sm text-zinc-600 hover:border-brand hover:text-brand"
          >
            {R.nextMonth} ←
          </Link>
        )}
      </div>

      <Card icon="layers" tone="blue" title={R.workTitle} hint={R.workHint}>
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <Compare label={R.carsIn} current={cur.carsIn} previous={prev.carsIn} />
            <p className="mt-2 text-xs text-zinc-400">{R.carsInHint}</p>
            {cur.sentWithoutCarIn > 0 && (
              <p className="mt-1 text-xs text-amber-700">{R.sentWithoutCarIn(cur.sentWithoutCarIn)}</p>
            )}
          </div>
          <div>
            <Compare label={R.opened} current={cur.opened.total} previous={prev.opened.total} />
            {tracks.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {tracks.map(([track, n]) => (
                  <li key={track} className="flex justify-between gap-3">
                    <span className="text-zinc-600">{TRACK_LABEL[track] ?? track}</span>
                    <span className="font-semibold text-ink">{n}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      <Card icon="timer" tone="violet" title={R.timesTitle} hint={R.timesHint}>
        <div className="grid gap-3 md:grid-cols-3">
          <StatTile label={R.toRequest} stat={cur.toRequest} prev={prev.toRequest} color={CYCLE_COLOR.collect} />
          <StatTile label={R.toApproval} stat={cur.toApproval} prev={prev.toApproval} color={CYCLE_COLOR.prepare} />
          <StatTile label={R.carInToClose} stat={cur.carInToClose} prev={prev.carInToClose} color={CYCLE_COLOR.payment} />
        </div>
      </Card>

      <Card icon="alert" tone="amber" title={R.stuckTitle} hint={R.stuckHint}>
        {!r.isCurrent ? (
          <p className="text-sm text-zinc-500">{R.stuckPastMonth}</p>
        ) : r.stuck.total === 0 ? (
          <p className="text-sm text-zinc-500">{R.stuckNone}</p>
        ) : (
          <div className="grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
            <div>
              <div className="text-4xl font-extrabold text-ink">{r.stuck.total}</div>
              <ul className="mt-3 space-y-1 text-sm">
                {OPEN_STAGES.filter((st) => r.stuck.byStage[st]).map((st) => (
                  <li key={st} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-zinc-600">
                      <Swatch color={STAGE_COLOR[st]} />
                      {STAGE_LABEL[st]}
                    </span>
                    <span className="font-semibold text-ink">{r.stuck.byStage[st]}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <ul className="divide-y divide-zinc-100 text-sm">
                {r.stuck.rows.map((row) => (
                  <li key={row.id} className="flex items-baseline justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <Link href={`/dashboard/${row.id}`} className="truncate font-medium text-ink hover:underline">
                        {row.client_name?.trim() || "ללא שם"}
                      </Link>
                      <span className="ms-2 text-xs text-zinc-500">
                        {isHandlingStatus(row.handling) ? HANDLING_LABEL[row.handling] : STAGE_LABEL[row.stage]}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-zinc-500">
                      {row.beyondWindow ? R.beyondWindow : R.days(row.days)}
                    </span>
                  </li>
                ))}
              </ul>
              {r.stuck.total > r.stuck.rows.length && (
                <p className="mt-2 text-xs text-zinc-400">{R.stuckMore(r.stuck.total - r.stuck.rows.length)}</p>
              )}
            </div>
          </div>
        )}
      </Card>

      <Card icon="userCheck" tone="emerald" title={R.selfTitle} hint={R.selfHint}>
        {curRate === null ? (
          <p className="text-sm text-zinc-500">{R.selfNone}</p>
        ) : (
          <div>
            <div className="flex items-baseline gap-3">
              <span className="text-4xl font-extrabold text-ink">{curRate}%</span>
              {prevRate !== null && <span className="text-xs text-zinc-400">{R.previous(`${prevRate}%`)}</span>}
            </div>
            <div className="mt-3">
              <Meter ratio={curRate / 100} label={`${curRate}%`} />
            </div>
            <p className="mt-2 text-sm text-zinc-500">
              {R.of(cur.selfCompletion.completed, cur.selfCompletion.links)}
            </p>
          </div>
        )}
      </Card>
    </main>
  );
}

function StatTile({ label, stat, prev, color }: { label: string; stat: Stat; prev: Stat; color: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 p-4">
      <div className="flex items-center gap-2 text-xs text-zinc-600">
        <Swatch color={color} />
        {label}
      </div>
      {stat.median === null ? (
        <div className="mt-2 text-sm text-zinc-400">
          {R.notEnough} ({stat.n})
        </div>
      ) : (
        <>
          <div className="mt-2 text-3xl font-extrabold text-ink">{R.days(stat.median)}</div>
          <div className="mt-0.5 text-xs text-zinc-400">{R.cases(stat.n)}</div>
        </>
      )}
      <div className="mt-1 text-xs text-zinc-400">
        {R.previous(prev.median === null ? R.notEnough : R.days(prev.median))}
      </div>
    </div>
  );
}

// This month against the last, on one scale: accent for now, gray for then.
function Compare({ label, current, previous }: { label: string; current: number; previous: number }) {
  const max = Math.max(current, previous);
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
        <span className="text-zinc-600">{label}</span>
        <span>
          <span className="text-2xl font-extrabold text-ink">{current}</span>
          <span className="ms-2 text-xs text-zinc-400">{R.previous(String(previous))}</span>
        </span>
      </div>
      <div className="space-y-[2px]">
        <HBar value={current} max={max} color={ACCENT} title={`${label}: ${current}`} />
        <HBar value={previous} max={max} color={DEEMPHASIS} title={`${R.prevMonth}: ${previous}`} />
      </div>
    </div>
  );
}
