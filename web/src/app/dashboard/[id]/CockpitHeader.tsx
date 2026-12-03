"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { chaseMessage, waHref } from "@/lib/wa";
import type { NextAction, TabKey } from "@/lib/cockpit/derive";
import type { HandlingStatus } from "@/lib/handling/types";
import { HANDLING_LABEL } from "@/lib/handling/copy";
import type { SendItem } from "@/lib/outbound/queue";
import HandlingDialog from "./HandlingDialog";
import { canRemind } from "@/lib/cockpit/reminder";
import ReminderButton from "./ReminderButton";
import DeleteClaimButton from "./DeleteClaimButton";

export type CockpitHeaderProps = {
  claimId: string;
  clientName: string | null;
  clientPhone: string | null;
  urgent: boolean;
  statusLabel: string;
  statusBadgeClass: string;
  daysOpen: number;
  daysSinceActivity: number | null;
  summary: string | null;
  nextAction: NextAction;
  chaseLabels: string[];
  pendingSend: SendItem | null;
  claimOpen: boolean; // status not closed/abandoned (gates the reminder); claimClosed is only status === "closed" (gates handling edits)
  uploadUrl: string;
  // Post-send handling: effective status (column or legacy milestone) + days in it.
  handlingEffective: HandlingStatus | null;
  handlingDays: number | null;
  claimClosed: boolean;
  // Recorded amounts, shown in the status dialog beside the payment field.
  demandAmount?: number | null;
  paidAmount?: number | null;
  // The claim's insurer as a directory key — the status dialog's "another insurer" leaves it out.
  currentInsurer?: string | null;
  // A claim opened by mistake can be removed until it is sent (lib/claims/delete.ts).
  canDelete: boolean;
  fileCount: number;
  onNavigate: (tab: TabKey) => void;
};

// The cockpit's fixed instrument panel: identity, story, one primary action.
// Chase + milestone semantics are moved verbatim from the old ReadinessStrip
// (same WhatsApp flow, same outbound-events instrumentation, same PATCH).
export default function CockpitHeader(p: CockpitHeaderProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [handlingOpen, setHandlingOpen] = useState(false);

  const chaseBody = chaseMessage({
    firstName: p.clientName?.split(" ")[0] ?? null,
    items: p.chaseLabels,
    uploadUrl: p.uploadUrl,
  });
  const chaseHref = waHref(p.clientPhone, chaseBody);

  async function advanceMilestone(key: string) {
    setBusy(true); setError(null);
    const res = await fetch(`/api/claims/${p.claimId}/checklist`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, done: true }),
    });
    setBusy(false);
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      setError((json as { error?: string }).error ?? "עדכון נכשל");
      return;
    }
    router.refresh();
  }

  const na = p.nextAction;
  // canRemind: with nothing due and nothing missing, the ad-hoc chase would falsely say documents are missing.
  const showReminder = p.claimOpen && canRemind(p.pendingSend, p.chaseLabels);
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-zinc-900">{p.clientName ?? "ללא שם"}</h1>
            {p.urgent && (
              <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-700 ring-1 ring-inset ring-red-200">
                ⚑ דחוף
              </span>
            )}
            <span className={`rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset ${p.statusBadgeClass}`}>
              {p.statusLabel}
            </span>
            {p.handlingEffective && (
              <span className="rounded-full bg-teal-100 px-3 py-1 text-sm font-medium text-teal-800 ring-1 ring-inset ring-teal-200">
                {HANDLING_LABEL[p.handlingEffective]}
                {p.handlingDays !== null && p.handlingDays > 0 && ` · ${p.handlingDays} ימים`}
              </span>
            )}
            {p.handlingEffective && !p.claimClosed && (
              <button
                type="button"
                onClick={() => setHandlingOpen(true)}
                className="rounded-full px-2.5 py-1 text-xs font-medium text-teal-700 ring-1 ring-inset ring-teal-300 hover:bg-teal-50"
              >
                עדכון סטטוס
              </button>
            )}
          </div>
          {p.clientPhone && <p className="mt-1 text-sm text-zinc-500" dir="ltr">{p.clientPhone}</p>}
          {showReminder && na.kind !== "chase" && (
            <div className="mt-2">
              <ReminderButton
                claimId={p.claimId} pendingSend={p.pendingSend}
                fallbackHref={chaseHref} fallbackBody={chaseBody} size="secondary"
              />
            </div>
          )}
        </div>
        <div className="shrink-0 text-end text-sm text-zinc-400">
          <div>
          {p.daysOpen === 0 ? "נפתחה היום" : `${p.daysOpen} ימים פתוחה`}
          {p.daysSinceActivity !== null && (
            <span className={p.daysSinceActivity >= 4 ? "text-amber-700" : ""}>
              {" · עדכון "}
              {p.daysSinceActivity === 0 ? "היום" : `לפני ${p.daysSinceActivity} ימים`}
            </span>
          )}
          </div>
          {p.canDelete && (
            <div className="mt-1">
              <DeleteClaimButton claimId={p.claimId} clientName={p.clientName} fileCount={p.fileCount} />
            </div>
          )}
        </div>
      </div>

      {p.summary && (
        <p className="mt-4 rounded-lg bg-zinc-50 px-4 py-3 text-sm leading-relaxed text-zinc-700">
          🤖 {p.summary}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3">
        <p className="text-sm font-semibold text-blue-900">
          הפעולה הבאה: <span className="font-normal">{na.line}</span>
        </p>
        <div className="flex items-center gap-2">
          {error && <span className="text-xs text-red-600">{error}</span>}
          {na.kind === "chase" ? (showReminder ? (
            <ReminderButton
              claimId={p.claimId} pendingSend={p.pendingSend}
              fallbackHref={chaseHref} fallbackBody={chaseBody} size="primary"
            />
          ) : null) : na.kind === "milestone" ? (
            <button
              type="button" disabled={busy} onClick={() => advanceMilestone(na.milestoneKey)}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {busy ? "מעדכן…" : `סמן: ${na.milestoneLabel}`}
            </button>
          ) : na.kind === "update_handling" ? (
            <button
              type="button" onClick={() => setHandlingOpen(true)}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              עדכון סטטוס
            </button>
          ) : na.kind === "insurer_email" ? (
            <button
              type="button"
              onClick={() => {
                p.onNavigate("overview");
                // After the tab switch has rendered the correspondence.
                setTimeout(() => document.getElementById("correspondence")?.scrollIntoView({ behavior: "smooth" }), 0);
              }}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              למייל ↓
            </button>
          ) : na.kind !== "none" ? (
            <button
              type="button" onClick={() => p.onNavigate(na.targetTab)}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              פתח ←
            </button>
          ) : null}
        </div>
      </div>

      {handlingOpen && (
        <HandlingDialog
          claimId={p.claimId}
          effective={p.handlingEffective}
          demandAmount={p.demandAmount}
          paidSoFar={p.paidAmount}
          currentInsurer={p.currentInsurer}
          onClose={() => setHandlingOpen(false)}
          onRedirected={() => p.onNavigate("send")}
        />
      )}
    </section>
  );
}
