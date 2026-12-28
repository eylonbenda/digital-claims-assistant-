import { createServiceClient } from "@/lib/supabase/service";
import { claimFlags, computeChecklist, chaseItemLabels, missingLateDocItems, satisfiedDocTypes } from "@/lib/claims/checklist";
import { isImportedClaim } from "@/lib/claims/existing";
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
import { SEND_RULES } from "./rules";
import { activeDocuments } from "@/lib/claims/active-documents";
import { readAll } from "@/lib/supabase/read-all";
import { EV_ASSISTANT_ACTION, touchesFor, type ActionEvent } from "@/lib/assistant/actions";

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

    const claims = await readAll((from, to) => {
      // Built per page: a PostgREST builder accumulates its order clauses.
      let query = svc
        .from("claims")
        .select(
          "id, client_name, client_phone, access_token, claim_type, created_at, checklist_state, summary_json, theft, lien, business_use, policy_activated, garage_network_rider",
        )
        .eq("agent_id", agentId)
        .not("status", "in", "(closed,abandoned)");
      if (opts?.claimId) query = query.eq("id", opts.claimId);
      return query.order("id").range(from, to);
    });
    if (claims.length === 0) return { send: [], doToday: [], waiting: [] };
    const ids = claims.map((c) => c.id);

    const since = new Date(now.getTime() - EVENTS_WINDOW_DAYS * DAY_MS).toISOString();
    const [tasks, docs, forms, events, actions] = await Promise.all([
      readAll<QueueTaskRow>((from, to) =>
        svc.from("tasks")
          .select("id, claim_id, key, title, due_at, status, source")
          .in("claim_id", ids).neq("status", "done")
          .order("id").range(from, to)),
      readAll((from, to) =>
        activeDocuments(svc.from("claim_documents").select("claim_id, type, uploaded_at"))
          .in("claim_id", ids).order("id").range(from, to)),
      readAll((from, to) =>
        svc.from("generated_forms").select("claim_id, kind").in("claim_id", ids).order("id").range(from, to)),
      readAll<OutboundEventRow>((from, to) =>
        svc.from("outbound_events")
          .select("claim_id, task_key, kind, created_at")
          .in("claim_id", ids)
          .gte("created_at", since)
          .order("id").range(from, to),
      ).catch((err: Error) => {
        // Same failure-visibility rule as brief.ts: name the likely migration.
        console.error(
          `outbound queue: events read failed (${err.message}) — queue hidden. Check that migration 008_outbound_events.sql has been applied to this database.`,
        );
        return null;
      }),
      // Phone calls the clerk recorded. Without them a handled client would be chased again.
      readAll<ActionEvent>((from, to) =>
        svc.from("claim_events")
          .select("claim_id, created_at, payload_json")
          .eq("type", EV_ASSISTANT_ACTION)
          .in("claim_id", ids)
          .gte("created_at", since)
          .order("id").range(from, to),
      ).catch((err: Error) => {
        console.error(`outbound queue: action events read failed (${err.message}) — queue hidden.`);
        return null;
      }),
    ]);
    if (!events || !actions) return null;

    const docsBy = new Map<string, { type: string; uploaded_at: string }[]>();
    for (const d of docs) {
      const list = docsBy.get(d.claim_id) ?? [];
      list.push({ type: d.type as string, uploaded_at: d.uploaded_at as string });
      docsBy.set(d.claim_id, list);
    }
    const formKindsBy = new Map<string, string[]>();
    for (const f of forms) {
      const list = formKindsBy.get(f.claim_id) ?? [];
      list.push(f.kind as string);
      formKindsBy.set(f.claim_id, list);
    }
    const briefBy = new Map((brief?.items ?? []).map((i) => [i.claim_id, i]));

    const queueClaims: QueueClaim[] = claims.map((c) => {
      const claimDocs = docsBy.get(c.id) ?? [];
      const facts = formFacts(
        formKindsBy.get(c.id) ?? [],
        isRepairPriced(effectiveClaimData(c.summary_json as ClaimSummaryJson)),
      );
      const flags = claimFlags(c);
      const checklist = computeChecklist(
        c.claim_type,
        new Set([
          ...satisfiedDocTypes(claimDocs, c.created_at as string, flags.licence_one_side),
          ...facts.generatedDocTypes,
        ]),
        facts.hasAccidentNotice,
        (c.checklist_state as Record<string, boolean> | null) ?? {},
        flags,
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
        last_doc_uploaded_at: claimDocs.length
          ? claimDocs.map((d) => d.uploaded_at).reduce((a, b2) => (a > b2 ? a : b2))
          : null,
        tier: b?.tier ?? null,
        reason: b?.reason ?? null,
        score: b?.score ?? 0,
      };
    });

    // A claim added after it was sent: its client was never asked through the app.
    const imported = new Set(claims.filter((c) => isImportedClaim(c.summary_json)).map((c) => c.id));

    return buildQueue({
      claims: queueClaims,
      tasks: tasks.filter((t) => !(imported.has(t.claim_id) && t.key && Object.hasOwn(SEND_RULES, t.key))),
      events,
      touches: ids.flatMap((id) => touchesFor(actions, id, "client").map((at) => ({ claim_id: id, at }))),
      origin,
      now,
    });
  } catch (err) {
    console.error("outbound queue failed:", err);
    return null;
  }
}
