// Calendar months for the owner's monthly report, cut at midnight Israel time —
// the owner reads "December" as his December, not UTC's. Pure; callers pass `now`.

const TZ = "Asia/Jerusalem";

// "YYYY-MM". Months compare correctly as strings.
export type MonthKey = string;

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function israelParts(t: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of PARTS.formatToParts(new Date(t))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return out;
}

// How far Israel's wall clock is ahead of UTC at instant `t` (2h or 3h).
function offsetMs(t: number): number {
  const p = israelParts(t);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(t / 1000) * 1000;
}

// The instant of midnight Israel time on the 1st of month `month0` (0-based, may
// overflow into the next year). Two passes settle a DST change near the boundary.
function startOf(year: number, month0: number): number {
  const wall = Date.UTC(year, month0, 1);
  const first = wall - offsetMs(wall);
  return wall - offsetMs(first);
}

export function parseMonth(v: unknown): MonthKey | null {
  return typeof v === "string" && MONTH_RE.test(v) ? v : null;
}

function split(key: MonthKey): [number, number] {
  const m = MONTH_RE.exec(key);
  if (!m) throw new Error(`bad month key: ${key}`);
  return [Number(m[1]), Number(m[2]) - 1];
}

const pad = (n: number) => String(n).padStart(2, "0");

export function monthOf(now: Date): MonthKey {
  const p = israelParts(now.getTime());
  return `${p.year}-${pad(p.month)}`;
}

export function shiftMonth(key: MonthKey, delta: number): MonthKey {
  const [y, m0] = split(key);
  const d = new Date(Date.UTC(y, m0 + delta, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

// [start, end) in epoch ms.
export function monthRange(key: MonthKey): { start: number; end: number } {
  const [y, m0] = split(key);
  return { start: startOf(y, m0), end: startOf(y, m0 + 1) };
}

// "דצמבר 2026".
export function monthLabel(key: MonthKey): string {
  const [y, m0] = split(key);
  return new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m0, 15)),
  );
}
