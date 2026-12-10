import Link from "next/link";
import { formatPlate } from "@/lib/intake/intake";

export type PendingIntake = { id: string; plate: string | null; photos: number; created_at: string };

function ago(iso: string, now: Date): string {
  const min = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return "עכשיו";
  if (min < 60) return `לפני ${min} דק׳`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? "לפני שעה" : `לפני ${h} שעות`;
  const d = Math.round(h / 24);
  return d === 1 ? "אתמול" : `לפני ${d} ימים`;
}

// Cars the workshop photographed that the clerk hasn't turned into claims yet
// (claims.intake_pending, migration 023). Kept out of the claims list until then.
export default function IntakeInbox({ items, now }: { items: PendingIntake[]; now: Date }) {
  if (!items.length) return null;
  return (
    <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
      <h2 className="mb-2 text-base font-bold text-ink">
        רכבים שהתקבלו במוסך <span className="font-normal text-muted">({items.length})</span>
      </h2>
      <ul className="divide-y divide-amber-200">
        {items.map((i) => (
          <li key={i.id}>
            <Link href={`/dashboard/${i.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:underline">
              <span className="font-semibold text-ink">
                <bdi dir="ltr">{i.plate ? formatPlate(i.plate) : "—"}</bdi>
              </span>
              <span className="text-sm text-muted">
                📷 {i.photos} · {ago(i.created_at, now)}
              </span>
              <span className="text-sm font-medium text-brand">לפתיחת תיק ←</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
