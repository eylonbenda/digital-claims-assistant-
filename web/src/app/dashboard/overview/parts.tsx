// Layout pieces shared by the overview's two tabs (מצב עכשיו, דוח חודשי).
import { IconTile, type IconName, type Tone } from "./charts";

export function Card({
  icon, tone, title, hint, children,
}: {
  icon: IconName; tone: Tone; title: string; hint: string; children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-5">
      <div className="mb-4 flex items-start gap-3">
        <IconTile name={icon} tone={tone} />
        <div>
          <h2 className="text-base font-bold text-zinc-900">{title}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

