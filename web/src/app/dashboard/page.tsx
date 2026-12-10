import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import NewClaimForm from "./NewClaimForm";
import Link from "next/link";
import ClaimsList from "./ClaimsList";
import IntakeInbox, { type PendingIntake } from "./IntakeInbox";
import BriefAutoRefresh from "./BriefAutoRefresh";
import { composeDashboard } from "@/lib/dashboard/compose";
import RefreshOnFocus from "./RefreshOnFocus";
import type { DraftLite } from "@/lib/dashboard/copy";
import { BUSINESS, CLAIMS_TITLE, greeting, hebDate } from "@/lib/dashboard/copy";
import { effectiveHandling } from "@/lib/handling/effective";
import { INSURER_DIRECTORY } from "@/lib/submission/directory";
import { briefEnabled } from "@/lib/dashboard/flags";
import { getOrCreateBrief, warmBriefRanking } from "@/lib/brief/brief";
import { createServiceClient } from "@/lib/supabase/service";
import { loadQueue } from "@/lib/outbound/load";
import type { OutboundQueue as OutboundQueueType } from "@/lib/outbound/queue";
import { isBusinessReply } from "@/lib/email/pending";
import { activeDocuments } from "@/lib/claims/active-documents";

// Bound the post-response window `after()` runs in. The ranking call is ~20-50s
// at a realistic book size; 60s is the ceiling on every Vercel plan, so a very
// large book may not finish warming. That degrades to "stays rules-only and
// retries on the next load" — never to a slow page. Only reached with the brief
// enabled; with it off nothing runs after the response.
export const maxDuration = 60;

// ?stage= / ?p= are read client-side (useSearchParams in ./Pager) so Back from a
// claim restores them even when the router serves a cached payload.
export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  // Absolute origin for links baked into rendered HTML (e.g. the WhatsApp
  // message body) — computed server-side so SSR and client hydration match.
  const hdrs = await headers();
  const host = hdrs.get("x-forwarded-host") ?? hdrs.get("host") ?? "";
  const proto = hdrs.get("x-forwarded-proto") ?? "https";
  const origin = host ? `${proto}://${host}` : "";

  // Agent row (agents.id ≠ auth uid). No row yet → no claims → no brief.
  // Best-effort: the brief must never break the dashboard, so a missing
  // service key or any lookup failure degrades to no-brief, not a 500.
  const showBrief = briefEnabled();
  let brief = null;
  let queue: OutboundQueueType | null = null;
  // True when this render is showing the rules-only ordering and a ranking is
  // being warmed behind it — drives the one-shot client refresh below.
  let awaitingRanking = false;
  try {
    const svc = createServiceClient();
    const { data: agentRow } = await svc
      .from("agents")
      .select("id")
      .eq("auth_user_id", user.id)
      .maybeSingle();
    if (agentRow) {
      // Brief off (the default): no model call, no day-cache read, no after().
      // The queue still loads — it takes the brief purely as an ordering hint and
      // already treats null as "no signal".
      if (!showBrief) {
        queue = await loadQueue(agentRow.id, origin, null);
      } else {
        // Never wait on the model here. The AI ranking is a ~20-50s call, and this
        // page has no Suspense boundary, so awaiting it held the entire dashboard
        // HTML — which is what made the first login of each day (the day-cache is
        // keyed on the UTC date, so 03:00 Israel time rolls it over) take ~35s.
        brief = await getOrCreateBrief(agentRow.id, { cachedOnly: true });
        // The queue takes the brief only as an ordering signal — a null brief
        // (AI down / cache broken) must not take the send queue down with it.
        queue = await loadQueue(agentRow.id, origin, brief);
        // Cold cache → fill it after the response is flushed, so this render pays
        // nothing and the next one gets the AI ordering. An empty book has nothing
        // to rank, so don't schedule a warm that would only no-op.
        if (brief && !brief.ai && brief.items.length > 0) {
          const agentId = agentRow.id;
          awaitingRanking = true;
          after(() => warmBriefRanking(agentId));
        }
      }
    }
  } catch {
    brief = null;
    queue = null;
    awaitingRanking = false;
  }

  // Business name (sender on the demand form) — only to nudge when it is still
  // empty; the form itself lives in /dashboard/settings. Own row via RLS.
  const { data: me } = await supabase
    .from("agents")
    .select("name")
    .eq("auth_user_id", user.id)
    .maybeSingle();

  const { data: claims } = await supabase
    .from("claims")
    .select(
      "id, client_name, client_phone, claim_type, status, urgent, created_at, submitted_at, access_token, handling_status, handling_status_changed_at, checklist_state, policy_insurer, at_fault_insurer, draft:summary_json->draft, client_plate:summary_json->collected->vehicle->>plate"
    )
    .order("created_at", { ascending: false });

  // Earliest open task per claim (RLS-scoped). due_at-ascending with nulls
  // last, so row 1 per claim = the next dated action.
  const { data: taskRows } = await supabase
    .from("tasks")
    .select("claim_id, title, status, due_at")
    .neq("status", "done")
    .order("due_at", { ascending: true, nullsFirst: false });

  // Newest upload per claim (RLS-scoped) — orders the list by activity and marks a
  // document that arrived after submit.
  const { data: docRows } = await activeDocuments(supabase
    .from("claim_documents")
    .select("claim_id, uploaded_at"))
    .order("uploaded_at", { ascending: false });
  const lastUploadBy = new Map<string, string>();
  const docCountBy = new Map<string, number>();
  for (const d of docRows ?? []) {
    if (!lastUploadBy.has(d.claim_id)) lastUploadBy.set(d.claim_id, d.uploaded_at);
    docCountBy.set(d.claim_id, (docCountBy.get(d.claim_id) ?? 0) + 1);
  }

  // Garage photo intake (migration 023): the plate the workshop typed, and cars not
  // yet turned into claims — those leave the list for their own block. Best-effort:
  // before 023 the columns are missing, and the list is simply as it was.
  const { data: intakeRows } = await supabase
    .from("claims")
    .select("id, plate, intake_pending, created_at")
    .or("plate.not.is.null,intake_pending.eq.true");
  const workshopPlateBy = new Map<string, string>();
  const pendingIntakes: PendingIntake[] = [];
  for (const r of intakeRows ?? []) {
    if (r.plate) workshopPlateBy.set(r.id, r.plate as string);
    if (r.intake_pending) {
      pendingIntakes.push({ id: r.id, plate: r.plate as string | null, photos: docCountBy.get(r.id) ?? 0, created_at: r.created_at as string });
    }
  }
  pendingIntakes.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const pendingIds = new Set(pendingIntakes.map((i) => i.id));

  // Newest inbound email filed on each claim, from anyone but the business itself
  // (RLS-scoped). Not narrowed to kind "insurer": that label depends on a domain list
  // that is never complete, and a message filed on a claim by subject id or thread is
  // a reply worth surfacing whoever sent it. Best-effort: before migration 013 the
  // table is missing, and the list then simply has no email activity.
  const { data: emailRows } = await supabase
    .from("claim_emails")
    .select("claim_id, received_at")
    .eq("direction", "inbound")
    .neq("kind", "business")
    .not("claim_id", "is", null)
    .order("received_at", { ascending: false });
  const lastEmailBy = new Map<string, string>();
  for (const e of emailRows ?? []) if (!lastEmailBy.has(e.claim_id)) lastEmailBy.set(e.claim_id, e.received_at);

  // Claims with an inbound email the clerk hasn't handled — "needs you" and the
  // badge until she does. Auto-replies are stored handled; auto-acks filed before
  // that are skipped by match_method. Best-effort: before migration 015 the query
  // fails and no claim is flagged.
  const { data: pendingRows } = await supabase
    .from("claim_emails")
    .select("claim_id, match_method, kind, subject, direction")
    .eq("direction", "inbound")
    .is("handled_at", null)
    .not("claim_id", "is", null);
  const pendingEmailBy = new Set(
    (pendingRows ?? []).filter((e) => e.match_method !== "auto_ack" && !isBusinessReply(e)).map((e) => e.claim_id as string),
  );

  // Third-party vehicle plates per claim (RLS-scoped) — searchable from the list.
  const { data: tpRows } = await supabase.from("third_parties").select("claim_id, plate");
  const tpPlatesBy = new Map<string, string[]>();
  for (const t of tpRows ?? []) {
    if (!t.plate) continue;
    const arr = tpPlatesBy.get(t.claim_id) ?? [];
    arr.push(t.plate);
    tpPlatesBy.set(t.claim_id, arr);
  }

  const now = new Date();
  const userName = user.email?.split("@")[0] ?? null;
  const rows = composeDashboard({
    claims: (claims ?? []).filter((c) => !pendingIds.has(c.id)).map((c) => ({
      id: c.id, client_name: c.client_name, claim_type: c.claim_type,
      status: c.status, submitted_at: c.submitted_at, created_at: c.created_at,
      // Only the draft is pulled (JSON path select), not the whole summary_json.
      draft: c.draft as DraftLite,
      last_upload_at: lastUploadBy.get(c.id) ?? null,
      last_email_at: lastEmailBy.get(c.id) ?? null,
      pending_email: pendingEmailBy.has(c.id),
      phone: c.client_phone, urgent: c.urgent, access_token: c.access_token,
      client_plate: (c.client_plate as string | null) ?? workshopPlateBy.get(c.id) ?? null,
      tp_plates: tpPlatesBy.get(c.id) ?? [],
      handling_changed_at: c.handling_status_changed_at,
      ...(() => {
        const effective = effectiveHandling(
          c.handling_status,
          (c.checklist_state as Record<string, boolean> | null) ?? {},
          c.claim_type,
        );
        const insurerKey = c.claim_type === "own_policy" ? c.policy_insurer : c.at_fault_insurer;
        return {
          handling_effective: effective,
          handling_insurer_label: insurerKey
            ? (INSURER_DIRECTORY[insurerKey]?.label ?? insurerKey)
            : null,
          handling_days: c.handling_status_changed_at
            ? Math.max(
                0,
                Math.floor(
                  (now.getTime() - new Date(c.handling_status_changed_at).getTime()) / 86_400_000,
                ),
              )
            : 0,
        };
      })(),
    })),
    queue, brief,
    openTasks: (taskRows ?? []).map((t) => ({ claim_id: t.claim_id, title: t.title, due_at: t.due_at })),
    now,
  });

  return (
    <>
      {showBrief && awaitingRanking && <BriefAutoRefresh />}
      <RefreshOnFocus />

      <main className="mx-auto max-w-5xl space-y-6 p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-ink">{CLAIMS_TITLE}</h1>
            <p className="mt-1 text-sm text-muted">
              {greeting(now)}
              {userName ? `, ${userName}` : ""} · {hebDate(now)}
            </p>
          </div>
          {/* Wide screens have this in the top bar. */}
          <div className="lg:hidden">
            <NewClaimForm />
          </div>
        </div>

        {!me?.name?.trim() && (
          <p className="rounded-xl border border-line bg-white px-4 py-3 text-sm text-ink">
            {BUSINESS.missingNote}{" "}
            <Link href="/dashboard/settings" className="font-medium text-brand hover:underline">
              {BUSINESS.missingAction}
            </Link>
          </p>
        )}

        <IntakeInbox items={pendingIntakes} now={now} />

        <ClaimsList rows={rows} nowIso={now.toISOString()} />
      </main>
    </>
  );
}
