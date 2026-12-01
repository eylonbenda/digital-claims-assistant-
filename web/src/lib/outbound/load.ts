import { createServiceClient } from "@/lib/supabase/service";
import { computeChecklist, chaseItemLabels, missingLateDocItems, satisfiedDocTypes } from "@/lib/claims/checklist";
import { formFacts, isRepairPriced } from "@/lib/forms/kinds";
import { effectiveClaimData, type ClaimSummaryJson } from "@/lib/formfill/effective";
import type { Brief } from "@/lib/brief/brief";
import {
  buildQueue,
  type OutboundEventRow,
  type OutboundQueue,
  type QueueClaim,
  type QueueTaskRow,
} from "./queue";
import { activeDocuments } from "@/lib/claims/active-documents";

const DAY_MS = 86_400_000;
// Events window: must cover the longest cooldown and the give-up count.
// 60 days is comfortably past both; older events can't change the queue.
const EVENTS_WINDOW_DAYS = 60;

// Best-effort: returns null on ANY failure so the dashboard renders without
// the panel (the getOrCreateBrief contract). In particular a failed
// outbound_events read must NOT degrade to "no events" — that would propose
// sends with no cooldown data and risk double-chasing a client.
export async function loadQueue(
  agentId: string,
  origin: string,
  brief: Brief | null,
  opts?: { claimId?: string }, // narrow to one claim (cockpit reminder button)
): Promise<OutboundQueue | null> {
  try {
    const svc = createServiceClient();
    const now = new Date();

    let claimsQuery = svc
      .from("claims")
      .select(
        "id, client_name, client_phone, access_token, claim_type, created_at, checklist_state, summary_json, theft, lien, business_use, policy_activated, garage_network_rider, no_repair",
      )
      .eq("agent_id", agentId)
      .not("status", "in", "(closed,abandoned)");
    if (opts?.claimId) claimsQuery = claimsQuery.eq("id", opts.claimId);
    const { data: claims, error: claimsErr } = await claimsQuery;
    if (claimsErr) throw claimsErr;
    if (!claims || claims.length === 0) return { send: [], doToday: [] };
    const ids = claims.map((c) => c.id);

    const [tasksRes, docsRes, formsRes, eventsRes] = await Promise.all([
      svc.from("tasks")
        .select("id, claim_id, key, title, due_at, status, source")
        .in("claim_id", ids).neq("status", "done"),
      activeDocuments(svc.from("claim_documents").select("claim_id, type, uploaded_at")).in("claim_id", ids),
      svc.from("generated_forms").select("claim_id, kind").in("claim_id", ids),
      svc.from("outbound_events")
        .select("claim_id, task_key, kind, created_at")
        .in("claim_id", ids)
        .gte("created_at", new Date(now.getTime() - EVENTS_WINDOW_DAYS * DAY_MS).toISOString()),
    ]);
    if (tasksRes.error) throw tasksRes.error;
    if (docsRes.error) throw docsRes.error;
    if (formsRes.error) throw formsRes.error;
    if (eventsRes.error) {
      // Same failure-visibility rule as brief.ts: name the likely migration.
      console.error(
        `outbound queue: events read failed (${eventsRes.error.message}) — queue hidden. Check that migration 008_outbound_events.sql has been applied to this database.`,
      );
      return null;
    }

    const docsBy = new Map<string, { type: string; uploaded_at: string }[]>();
    for (const d of docsRes.data ?? []) {
      const list = docsBy.get(d.claim_id) ?? [];
      list.push({ type: d.type as string, uploaded_at: d.uploaded_at as string });
      docsBy.set(d.claim_id, list);
    }
    const formKindsBy = new Map<string, string[]>();
    for (const f of formsRes.data ?? []) {
      const list = formKindsBy.get(f.claim_id) ?? [];
      list.push(f.kind as string);
      formKindsBy.set(f.claim_id, list);
    }
    const briefBy = new Map((brief?.items ?? []).map((i) => [i.claim_id, i]));

    const queueClaims: QueueClaim[] = claims.map((c) => {
      const docs = docsBy.get(c.id) ?? [];
      const facts = formFacts(
        formKindsBy.get(c.id) ?? [],
        isRepairPriced(effectiveClaimData(c.summary_json as ClaimSummaryJson)),
      );
      const checklist = computeChecklist(
        c.claim_type,
        new Set([...satisfiedDocTypes(docs, c.created_at as string), ...facts.generatedDocTypes]),
        facts.hasAccidentNotice,
        (c.checklist_state as Record<string, boolean> | null) ?? {},
        {
          theft: !!c.theft, lien: !!c.lien, business_use: !!c.business_use,
          policy_activated: !!c.policy_activated, garage_network_rider: !!c.garage_network_rider, no_repair: !!c.no_repair,
        },
        undefined,
        c.created_at as string,
      );
      const b = briefBy.get(c.id);
      return {
        claim_id: c.id,
        client_name: c.client_name,
        client_phone: c.client_phone,
        access_token: c.access_token,
        // Client-suppliable docs only — a "blocking" item can also be the
        // system-generated accident form (kind='form') or a milestone the agent
        // owns (kind='milestone'), neither of which the client can send back over
        // WhatsApp (review finding #1).
        blocking_labels: chaseItemLabels(checklist),
        // Mandatory late-section doc items, not-done — a superset of blocking_labels
        // that also surfaces mandatory docs the checklist deliberately doesn't gate
        // readiness on (repair_receipt, the assessor fee docs, etc.) so
        // collect_private_report_docs can actually ask for them (finding #2).
        missing_doc_labels: missingLateDocItems(checklist).map((i) => i.label),
        last_doc_uploaded_at: docs.length
          ? docs.map((d) => d.uploaded_at).reduce((a, b2) => (a > b2 ? a : b2))
          : null,
        tier: b?.tier ?? null,
        reason: b?.reason ?? null,
        score: b?.score ?? 0,
      };
    });

    return buildQueue({
      claims: queueClaims,
      tasks: (tasksRes.data ?? []) as QueueTaskRow[],
      events: (eventsRes.data ?? []) as OutboundEventRow[],
      origin,
      now,
    });
  } catch (err) {
    console.error("outbound queue failed:", err);
    return null;
  }
}
