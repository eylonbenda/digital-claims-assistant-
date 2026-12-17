import Link from "next/link";
import { REPORT_COPY as R } from "@/lib/overview/report-copy";

// The overview's two views as plain links, so each is its own server-rendered page
// with its own URL (and the monthly report's ?m= survives Back).
const TABS = [
  { key: "now", href: "/dashboard/overview", label: R.tabNow },
  { key: "monthly", href: "/dashboard/overview/report", label: R.tabMonthly },
] as const;

export function OverviewTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav className="flex gap-1 border-b border-zinc-200" aria-label="תצוגות הסקירה">
      {TABS.map((t) => {
        const on = t.key === active;
        return (
          <Link
            key={t.key}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              on ? "border-brand text-brand" : "border-transparent text-zinc-500 hover:text-ink"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
