import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { chaseableLabels, licenceOneSide, readinessCount } from "@/lib/claims/checklist";
import { classifyFromClaimData } from "@/lib/claims/classify";
import {
  needsAnalysis,
  readCachedAnalysis,
  warmAnalysis,
  type SummaryJson,
} from "@/lib/claims/analysis-cache";
import { toClaimData, type State } from "@/lib/collection/claim-state";
import { effectiveClaimData, garageNameDefault, type ClaimSummaryJson } from "@/lib/formfill/effective";
import { templates } from "@/lib/formfill";
import ClaimDocuments, { type DocView } from "./ClaimDocuments";
import ShareWithAppraiser from "./ShareWithAppraiser";
import IntakeConfirm, { type MergeTarget } from "./IntakeConfirm";
import { formatPlate, normalizePlate } from "@/lib/intake/intake";
import { shareUrl } from "@/lib/shares/share";
import FormGenerator, { type InsurerOption } from "./FormGenerator";
import FormFieldEditor from "./FormFieldEditor";
import DemandFormPanel from "./DemandFormPanel";
import { demandAddressee } from "@/lib/demand/inputs";
import { INSURER_DIRECTORY, claimsAddress } from "@/lib/submission/directory";
import ChecklistPanel from "./ChecklistPanel";
import NoRepairToggle from "./NoRepairToggle";
import { consentFormReady } from "@/lib/formfill/consent";
import AgentDocUpload from "./AgentDocUpload";
import DocDropZone from "./DocDropZone";
import AmountsCard from "./AmountsCard";
import InsurerNumbersCard from "./InsurerNumbersCard";
import { statedRef } from "@/lib/email/insurer-ref";
import AppraiserSuggestion from "./AppraiserSuggestion";
import { EV_EXTRACTED, EV_RESOLVED, isSourceDocType, pendingSuggestion } from "@/lib/demand/appraiser-suggestion";
import { toAmount } from "@/lib/handling/amounts";
import { computeDamageTotals } from "@/lib/demand/damages";
import ClaimTypeConfirm from "./ClaimTypeConfirm";
import CockpitTabs from "./CockpitTabs";
import NotesPanel, { type NoteView } from "./NotesPanel";
import TasksPanel, { type TaskView } from "./TasksPanel";
import { deriveCockpit, type TabKey } from "@/lib/cockpit/derive";
import { effectiveHandling } from "@/lib/handling/effective";
import { deleteBlocker } from "@/lib/claims/delete";
import { isImportedClaim } from "@/lib/claims/existing";
import { loadQueue } from "@/lib/outbound/load";
import { isRepairPriced, FORM_KIND } from "@/lib/forms/kinds";
import { buildSubmission, type SubmissionSource } from "@/lib/submission/build";
import { otherDocuments } from "@/lib/submission/compose";
import { matchInsurer } from "@/lib/submission/match";
import SubmissionPanel, { type SubmissionView } from "./SubmissionPanel";
import ClaimTimeline from "./ClaimTimeline";
import type { TimelineEvent } from "@/lib/email/timeline";
import { bundledIn } from "@/lib/claims/shared-files";
import { loadClaimEmails, loadEmailFeature } from "@/lib/email/load";
import { isAutoEmail, isPendingEmail, noteHeadline } from "@/lib/email/pending";
import {
  EV_EMAIL_ANALYZED,
  proposalsForClaim,
  type ProposalEvent,
} from "@/lib/email/proposal";
import { insurerEmailAiEnabled, runEmailProposal } from "@/lib/email/propose-run";
import { addressOf } from "@/lib/email/classify";
import { allowedRecipients, replyRecipient, replySubject } from "@/lib/email/compose-send";
import { sendCutoff } from "@/lib/email/compose-files";
import { EV_INSURER_NUDGED, nudgeBody, nudgeHeadline, nudgeState } from "@/lib/handling/nudge";
import { insurerAddresses } from "@/lib/email/business-reply";
import { docLabel } from "@/lib/claims/doc-labels";
import { activeDocuments, supersededDocuments } from "@/lib/claims/active-documents";

const BUCKET = "claim-docs";
const SIGNED_TTL = 60 * 60; // 1h — agent viewing session

// Bounds the post-response window a cold-cache warmAnalysis() runs in (after()).
// Same bound as the dashboard index's brief warm.
export const maxDuration = 60;

type GeneratedForm = {
  id: string;
  insurer: string | null;
  created_at: string;
  url: string | null;
};

const INSURER_LABEL: Record<string, string> = {
  migdal: "מגדל",
  menora: "מנורה",
  hachshara: "הכשרה",
  harel: "הראל",
  clal: "כלל",
  phoenix: "הפניקס",
  ayalon: "איילון",
  shlomo: "שלמה",
  libra: "ליברה",
  aig: "AIG",
  shomera: "שומרה",
  haklai: "חקלאי",
  kash: "קש",
  wesure: "ווישור",
  anchor: "אנקור",
  direct: "ביטוח ישיר",
};

const TYPE_LABEL: Record<string, string> = {
  own_policy: "פוליסת הלקוח",
  third_party_report: "צד ג' — דוח",
  third_party_settlement: "צד ג' — הסדר",
  unknown: "—",
};

const STATUS_LABEL: Record<string, string> = {
  created: "נוצר",
  in_progress: "בטיפול",
  submitted: "הוגש",
  classified: "סווג",
  form_generated: "טופס נוצר",
  checklist_active: "בטיפול פעיל",
  closed: "סגור",
  abandoned: "נטוש",
};

// Scannable status pill — color encodes lifecycle stage so the agent reads state
// at a glance instead of parsing an inline label.
const STATUS_BADGE: Record<string, string> = {
  created: "bg-zinc-100 text-zinc-600 ring-zinc-200",
  in_progress: "bg-blue-100 text-blue-800 ring-blue-200",
  submitted: "bg-indigo-100 text-indigo-800 ring-indigo-200",
  classified: "bg-violet-100 text-violet-800 ring-violet-200",
  form_generated: "bg-teal-100 text-teal-800 ring-teal-200",
  checklist_active: "bg-amber-100 text-amber-800 ring-amber-200",
  closed: "bg-green-100 text-green-800 ring-green-200",
  abandoned: "bg-red-100 text-red-700 ring-red-200",
};

export default async function ClaimDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const tabParam = (await searchParams).tab;
  const initialTab: TabKey =
    // "work" was a tab until 2026-11; old links fall back to the overview.
    tabParam === "send" || tabParam === "form" || tabParam === "files" ? tabParam : "overview";

  // Absolute origin for links baked into rendered HTML (e.g. the WhatsApp
  // message body) — computed server-side so SSR and client hydration match.
  const hdrs = await headers();
  const host = hdrs.get("x-forwarded-host") ?? hdrs.get("host") ?? "";
  const proto = hdrs.get("x-forwarded-proto") ?? "https";
  const origin = host ? `${proto}://${host}` : "";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // RLS scopes this to the agent's own claims — a foreign id returns null.
  const { data: claim } = await supabase
    .from("claims")
    .select(
      "id, client_name, client_phone, claim_type, status, urgent, access_token, policy_insurer, at_fault_insurer, handling_status, handling_status_changed_at, summary_json, created_at, submitted_at, checklist_state, theft, lien, business_use, policy_activated, garage_network_rider, no_repair"
    )
    .eq("id", id)
    .single();

  if (!claim) notFound();

  // Amounts are read on their own, best-effort: until migration 012 is applied the
  // columns do not exist, and that must hide the card rather than break the page.
  const { data: amountRow, error: amountErr } = await supabase
    .from("claims")
    .select("demand_amount, paid_amount")
    .eq("id", id)
    .maybeSingle();
  if (amountErr) {
    console.error(
      `claim amounts read failed (${amountErr.message}) — card hidden. Check that migration 012_claim_amounts.sql has been applied to this database.`,
    );
  }
  const amounts = amountErr
    ? null
    : {
        demand_amount: toAmount(amountRow?.demand_amount),
        paid_amount: toAmount(amountRow?.paid_amount),
      };

  // The insurer's claim/policy number, read on its own and best-effort: until
  // migration 022 is applied the columns do not exist, and that hides the card.
  const { data: refRow, error: refErr } = await supabase
    .from("claims")
    .select("insurer_claim_number, insurer_policy_number")
    .eq("id", id)
    .maybeSingle();
  if (refErr) {
    console.error(
      `claim insurer numbers read failed (${refErr.message}) — card hidden. Check that migration 022_claim_insurer_numbers.sql has been applied to this database.`,
    );
  }

  // Garage photo intake (migration 023), read on its own and best-effort: before
  // 023 the columns are missing, and the claim simply shows as it always did.
  const { data: intakeRow } = await supabase
    .from("claims")
    .select("plate, intake_pending")
    .eq("id", id)
    .maybeSingle();
  const intakePending = !!intakeRow?.intake_pending;
  let mergeTargets: MergeTarget[] = [];
  if (intakePending) {
    const { data: openRows } = await supabase
      .from("claims")
      .select("id, client_name, created_at, plate, intake_pending, collected_plate:summary_json->collected->vehicle->>plate")
      .neq("id", id)
      .not("status", "in", "(closed,abandoned)")
      .order("created_at", { ascending: false });
    mergeTargets = (openRows ?? [])
      .filter((r) => !r.intake_pending)
      .map((r) => {
        const p = (r.plate as string | null) ?? (r.collected_plate as string | null);
        return {
          id: r.id as string,
          label: [r.client_name?.trim() || "ללא שם", p ? formatPlate(normalizePlate(p)) : null].filter(Boolean).join(" · "),
        };
      });
  }

  // The appraiser link, read on its own and best-effort: until migration 020 is
  // applied the table does not exist, and that must hide the card, not break the page.
  // Only the clerk's link (doc_ids null): one made on the capture screen shows a
  // few photos and is not hers to copy. "*" so this works before migration 023.
  const { data: shareRows, error: shareErr } = await supabase
    .from("claim_shares")
    .select("*")
    .eq("claim_id", id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  const shareRow = (shareRows ?? []).find((r) => !Array.isArray(r.doc_ids)) as { token: string; expires_at: string } | undefined;
  if (shareErr) {
    console.error(
      `claim share read failed (${shareErr.message}) — card hidden. Check that migration 020_claim_shares.sql has been applied to this database.`,
    );
  }

  // RLS-scoped reads (claim_belongs_to_me): the claimant-uploaded docs, the
  // auto-generated accident-notice form(s), and the agent's notes.
  const [{ data: rows }, { data: formRows }, { data: noteRows }, { data: taskRows }, { data: tpRows }, { data: agentRow }, { data: agentKindRow }] = await Promise.all([
    activeDocuments(supabase
      .from("claim_documents")
      .select("id, type, storage_path, mime, uploaded_at"))
      .eq("claim_id", id)
      .order("uploaded_at", { ascending: true }),
    supabase
      .from("generated_forms")
      .select("id, insurer, storage_path, created_at, kind")
      .eq("claim_id", id)
      .order("created_at", { ascending: false }),
    supabase
      .from("claim_notes")
      .select("id, body, created_at")
      .eq("claim_id", id)
      .order("created_at", { ascending: false }),
    supabase
      .from("tasks")
      .select("id, key, title, status, due_at, note, source")
      .eq("claim_id", id)
      .order("due_at", { ascending: true }),
    supabase.from("third_parties").select("plate, insurer").eq("claim_id", id),
    supabase.from("agents").select("id, name").eq("auth_user_id", user.id).maybeSingle(),
    // Separate from agentRow on purpose: before migration 014 is applied `kind` doesn't
    // exist and this read errors — that must only disable the garage-name default.
    supabase.from("agents").select("name, kind").eq("auth_user_id", user.id).maybeSingle(),
  ]);
  const notes: NoteView[] = noteRows ?? [];
  const tasks: TaskView[] = taskRows ?? [];
  const openTasks = tasks.filter((t) => t.status !== "done");

  // Cached AI analysis (summary_json.analysis): the narrative signals (incident kind /
  // inferred fault) the structured fields alone can't provide. Normally warmed at
  // submit; if it's cold (or stale after an edit) this render goes without it and the
  // model runs after the response is flushed, so the next view has it. Never awaited
  // here — this page has no Suspense boundary.
  const summaryJson = claim.summary_json as SummaryJson;
  const analysis = readCachedAnalysis(summaryJson);
  if (needsAnalysis(summaryJson)) {
    const claimId = claim.id;
    after(() => warmAnalysis(claimId));
  }

  // Deterministic classifier, now narrative-aware when analysis is available. This is
  // the proposal + confidence the agent sees before confirming.
  const collected = summaryJson?.collected;
  const classification = collected
    ? classifyFromClaimData(
        toClaimData(collected),
        analysis
          ? {
              incidentKind: analysis.incident_kind,
              inferredFault: analysis.fault_assessment.inferred,
            }
          : undefined,
      )
    : null;

  // Canonical data that fills the accident-notice form: the agent's edits if any,
  // else the client's submission. Drives the editable form-field panel.
  const formSummary = claim.summary_json as ClaimSummaryJson;
  const formClaimData = effectiveClaimData(formSummary, {
    garageName: garageNameDefault(agentKindRow),
  });
  const formDataEdited = !!formSummary?.form_data;
  // Who a demand form (third_party_report) is addressed to — same rule as generation.
  const demandAddresseeKey = demandAddressee(
    ((claim as Record<string, unknown>).at_fault_insurer as string | null) ?? null,
    formClaimData,
  );

  // Figures read from the appraiser report / fee invoice that the clerk has not answered yet (demand
  // claims only). Best-effort: a failed read just means no suggestion card.
  const { data: amountEvents } =
    claim.claim_type === "third_party_report" && claim.status !== "closed"
      ? await supabase
          .from("claim_events")
          .select("type, payload_json")
          .eq("claim_id", id)
          .in("type", [EV_EXTRACTED, EV_RESOLVED])
          .order("created_at", { ascending: false })
          .limit(50)
      : { data: null };
  const appraiserSuggestion =
    amountEvents && formClaimData
      ? pendingSuggestion(
          amountEvents,
          new Map(
            (rows ?? []).filter((r) => isSourceDocType(r.type)).map((r) => [r.id as string, r.type as string]),
          ),
          formClaimData.damages,
        )
      : null;
  // Re-seeds the form editor after amounts were applied from outside it.
  const amountsAppliedCount = (amountEvents ?? []).filter(
    (e) => e.type === EV_RESOLVED && (e.payload_json as { outcome?: unknown } | null)?.outcome === "applied",
  ).length;

  // The checklist and the insurer-ready submission, from the same builder the send
  // route uses — what this page shows is what gets sent.
  // generated_forms holds more than the accident notice: only that kind feeds the form list and hasStoredForm.
  const accidentFormRows = (formRows ?? []).filter((r) => r.kind === FORM_KIND.accidentNotice);
  // Files a newer upload replaced (migration 019) — only for the files tab's restore list.
  const { data: replacedRows } = await supersededDocuments(supabase
    .from("claim_documents")
    .select("id, type, storage_path, uploaded_at"))
    .eq("claim_id", id)
    .order("uploaded_at", { ascending: false });
  const demandFormRows = (formRows ?? []).filter((r) => r.kind === FORM_KIND.demand);
  const checklistState = ((claim as Record<string, unknown>).checklist_state as Record<string, boolean> | null) ?? {};
  const oneSidedLicence = licenceOneSide(claim.summary_json, checklistState);
  const consentFormAvailable = consentFormReady(
    {
      claimType: claim.claim_type,
      policyInsurer: claim.policy_insurer,
      tpInsurer: tpRows?.[0]?.insurer ?? null,
    },
    claim.summary_json as ClaimSummaryJson,
  );
  const { checklist: checklistItems, submission } = buildSubmission({
    claim: claim as unknown as SubmissionSource["claim"],
    docs: (rows ?? []).map((r) => ({ type: r.type as string, storage_path: r.storage_path })),
    forms: (formRows ?? []).map((r) => ({ insurer: r.insurer, storage_path: r.storage_path, kind: r.kind as string })),
    thirdParties: tpRows ?? [],
    agencyName: agentRow?.name ?? null,
  });

  // Ownership is already proven by the RLS queries above; the service client only
  // mints short-lived signed URLs for the private bucket (Storage RLS is separate).
  const docs: DocView[] = [];
  const forms: GeneratedForm[] = [];
  let urlByPath = new Map<string, string | null>();
  // A file filed under two types (a report that holds the fee invoice) is signed once.
  const allPaths = [...new Set([
    ...(rows ?? []).map((r) => r.storage_path),
    ...(formRows ?? []).map((r) => r.storage_path),
    ...(replacedRows ?? []).map((r) => r.storage_path),
  ])];
  if (allPaths.length) {
    const svc = createServiceClient();
    const { data: signed } = await svc.storage
      .from(BUCKET)
      .createSignedUrls(allPaths, SIGNED_TTL);
    urlByPath = new Map(
      (signed ?? []).flatMap((s) =>
        s.path ? [[s.path, s.error ? null : s.signedUrl] as [string, string | null]] : [],
      ),
    );
    const partOf = bundledIn(rows ?? []);
    for (const r of rows ?? []) {
      docs.push({
        id: r.id,
        type: r.type,
        mime: r.mime,
        uploaded_at: r.uploaded_at,
        url: urlByPath.get(r.storage_path) ?? null,
        bundledIn: partOf.get(r.id) ?? null,
        alsoFiledAs: (rows ?? [])
          .filter((o) => o.id !== r.id && o.storage_path === r.storage_path && partOf.has(o.id) && !partOf.has(r.id))
          .map((o) => o.type),
      });
    }
    for (const r of accidentFormRows) {
      forms.push({
        id: r.id,
        insurer: r.insurer,
        created_at: r.created_at,
        url: urlByPath.get(r.storage_path) ?? null,
      });
    }
  }

  // docType → newest signed URL, so a satisfied checklist doc-item links straight
  // to the file that satisfied it. `docs` is ascending by uploaded_at, so the last
  // write per type wins (= most recent upload).
  const docUrlByType: Record<string, string> = {};
  for (const d of docs) if (d.url) docUrlByType[d.type] = d.url;
  // Files per type — the licence row shows "1 of 2" while one side is missing.
  const docCountByType: Record<string, number> = {};
  for (const r of rows ?? []) docCountByType[r.type] = (docCountByType[r.type] ?? 0) + 1;

  const statusBadge =
    STATUS_BADGE[claim.status] ?? "bg-zinc-100 text-zinc-600 ring-zinc-200";

  // ── Readiness + triage signals (all derived, no extra I/O) ────────────────
  const readiness = readinessCount(checklistItems);
  const blockingMissing = checklistItems
    .filter((i) => i.blocking && !i.done)
    .map((i) => ({
      key: i.key,
      label: i.label,
      kind: i.kind,
      clientSuppliable: i.clientSuppliable,
    }));
  const nextMilestone =
    checklistItems.find((i) => i.kind === "milestone" && !i.done) ?? null;

  // Server Component renders once per request, so a single clock read is stable for this render.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const daysOpen = Math.max(
    0,
    Math.floor((now - new Date(claim.created_at).getTime()) / 86_400_000),
  );
  // Latest touch on the case file: submission, any doc upload, or agent note.
  const lastActivityTs = Math.max(
    claim.submitted_at ? new Date(claim.submitted_at).getTime() : 0,
    ...(rows ?? []).map((r) => new Date(r.uploaded_at).getTime()),
    ...notes.map((n) => new Date(n.created_at).getTime()),
  );
  const daysSinceActivity = lastActivityTs
    ? Math.floor((now - lastActivityTs) / 86_400_000)
    : null;

  const confirmed = claim.claim_type !== "unknown";
  // A confirmed track is a made decision: the proposal (and its confidence) stops
  // asking for attention, and the overview shows only a way to change it.
  const classificationNeedsAttention = !confirmed;

  // Insurer options for manual fill — derived from the template registry.
  const insurerOptions: InsurerOption[] = Object.keys(templates).map((key) => ({
    key,
    label: INSURER_LABEL[key] ?? key,
  }));

  // ── Prepare-and-confirm submission (spec: 2026-10-21-claim-handling) ──────
  const handlingChangedAt = (claim as Record<string, unknown>).handling_status_changed_at as
    | string
    | null;
  const handlingEffective = effectiveHandling(
    (claim as Record<string, unknown>).handling_status as string | null,
    checklistState,
    claim.claim_type,
  );
  const submissionView: SubmissionView | null =
    submission && !handlingEffective
      ? {
          insurerKey: submission.insurerKey,
          recipient: submission.recipient,
          subject: submission.subject,
          body: submission.body,
          bodyParts: submission.bodyParts,
          formInsurer: submission.formInsurer,
          attachments: submission.attachments.map((a) => ({
            label: a.label,
            url: urlByPath.get(a.storagePath) ?? null,
            path: a.storagePath,
          })),
          // The claim's files outside the default packet — the clerk can add them.
          otherDocs: otherDocuments(
            (rows ?? []).map((r) => ({ id: r.id as string, type: r.type as string, storage_path: r.storage_path })),
            new Set(submission.attachments.map((a) => a.storagePath)),
          ).map((d) => ({ id: d.id, label: d.label, url: urlByPath.get(d.storagePath) ?? null, path: d.storagePath })),
        }
      : null;

  // Email: whether this business sends from the app, and what was sent and received
  // on this claim. Both are null/empty when the feature is off or migration 013 is missing.
  const emailFeature = await loadEmailFeature(supabase, user.id);
  const claimEmails = emailFeature ? ((await loadClaimEmails(supabase, claim.id)) ?? []) : [];
  // Status changes interleaved with the mail on the timeline. Best-effort: on a
  // failed read the timeline shows the mail alone.
  // Read also for a sent claim with no mail on it yet (sent by copy-paste): the
  // reminder to a silent insurer counts from its submission_confirmed.
  const { data: timelineEventRows } = claimEmails.length || (emailFeature && handlingEffective)
    ? await supabase
        .from("claim_events")
        .select("type, created_at, payload_json")
        .eq("claim_id", claim.id)
        .in("type", ["submission_confirmed", "handling_changed", "insurer_redirected", EV_EMAIL_ANALYZED, EV_INSURER_NUDGED])
    : { data: null };
  const timelineEvents = (timelineEventRows ?? []).filter(
    (e) => e.type !== EV_EMAIL_ANALYZED && e.type !== EV_INSURER_NUDGED,
  ) as TimelineEvent[];
  // AI proposals on the emails still waiting for the clerk (spec 2026-12-02). Only
  // showable ones reach the UI; a proposal made from a status the claim has since
  // left is re-run after the response, never during the render.
  const proposalEvents = (timelineEventRows ?? []).filter((e) => e.type === EV_EMAIL_ANALYZED) as ProposalEvent[];
  const pendingClaim = { handlingEffective, closed: claim.status === "closed" };
  const { proposals: emailProposals, stale } = proposalsForClaim(
    proposalEvents,
    claimEmails,
    pendingClaim,
    insurerEmailAiEnabled(),
  );
  if (stale.length) {
    after(() =>
      Promise.all(stale.map((emailId) => runEmailProposal(createServiceClient(), { claimId: claim.id, emailId }))),
    );
  }
  // What the insurer's mail on this claim states as its claim / policy number, offered
  // in the card for the clerk to confirm.
  const insurerTexts = claimEmails
    .filter((e) => e.direction === "inbound" && e.kind !== "business")
    .flatMap((e) => [e.subject, e.text_body]);
  const insurerNumbers = refErr
    ? null
    : {
        values: {
          insurer_claim_number: (refRow?.insurer_claim_number as string | null) ?? null,
          insurer_policy_number: (refRow?.insurer_policy_number as string | null) ?? null,
        },
        suggested: {
          insurer_claim_number: statedRef(insurerTexts, "claim"),
          insurer_policy_number: statedRef(insurerTexts, "policy"),
        },
      };
  const evidenceOnClaim = {
    payment_notice: (rows ?? []).some((r) => r.type === "payment_notice"),
    rejection_letter: (rows ?? []).some((r) => r.type === "rejection_letter"),
  };
  // Compose (reply / new email): the addresses already on the claim — the same set the
  // send route enforces — and the files the clerk can attach (the server enforces the size budget).
  const confirmedRecipients = timelineEventRows
    ? [...timelineEventRows]
        .filter((e) => e.type === "submission_confirmed")
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
        .flatMap((e) => {
          const rec = (e.payload_json as { recipient?: unknown } | null)?.recipient;
          return typeof rec === "string" ? [rec] : [];
        })
    : [];
  const composeRecipients = [...allowedRecipients(claimEmails, confirmedRecipients)];
  const claimInsurerAddresses = [...insurerAddresses(claimEmails, confirmedRecipients)];
  const lastOutboundTo = claimEmails
    .filter((e) => e.direction === "outbound" && e.to_addrs[0] && !e.delivery_failed)
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0]?.to_addrs[0];
  const composeDefaultRecipient = (() => {
    const a = lastOutboundTo ?? confirmedRecipients[confirmedRecipients.length - 1];
    return a ? addressOf(a).toLowerCase() : null;
  })();
  const composeDocuments = (() => {
    const perType = new Map<string, number>();
    (rows ?? []).forEach((d) => perType.set(d.type as string, (perType.get(d.type as string) ?? 0) + 1));
    const seen = new Map<string, number>();
    return (rows ?? []).map((d) => {
      const type = d.type as string;
      const n = perType.get(type)!;
      const i = (seen.get(type) ?? 0) + 1;
      seen.set(type, i);
      return {
        id: d.id as string,
        label: n > 1 ? `${docLabel(type)} (${i}/${n})` : docLabel(type),
        uploadedAt: d.uploaded_at as string,
      };
    });
  })();
  // Files after the insurer last got the whole claim are listed first in the form.
  const composeSentCutoff = sendCutoff(
    (timelineEventRows ?? []).filter((e) => e.type === "submission_confirmed").map((e) => String(e.created_at)),
    claim.submitted_at ?? null,
  );
  // A reminder to an insurer that has gone quiet (pilot: the clerk chases weekly).
  // Offered only where the business sends from the app; she reads it, edits it, sends it.
  const nudge = (() => {
    if (!emailFeature || !handlingEffective || composeRecipients.length === 0) return null;
    const state = nudgeState({
      status: handlingEffective,
      closed: claim.status === "closed",
      emails: claimEmails,
      sentAt: sendCutoff(
        (timelineEventRows ?? []).filter((e) => e.type === "submission_confirmed").map((e) => String(e.created_at)),
        null,
      ),
      nudgedAts: (timelineEventRows ?? []).filter((e) => e.type === EV_INSURER_NUDGED).map((e) => String(e.created_at)),
      now: new Date(now),
    });
    if (!state) return null;
    // Into the insurer's own thread when it has written (its handler reads that one),
    // else a new email under the claim's subject to the address the claim went to.
    const lastInsurerMail = claimEmails
      .filter((e) => e.direction === "inbound" && e.kind !== "business" && !isAutoEmail(e))
      .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
    return {
      headline: nudgeHeadline(state),
      body: nudgeBody({
        status: handlingEffective,
        state,
        insurerClaimNumber: (refRow?.insurer_claim_number as string | null | undefined) ?? null,
        businessName: agentRow?.name ?? null,
      }),
      replyTo: lastInsurerMail
        ? {
            emailId: lastInsurerMail.id,
            to: replyRecipient(lastInsurerMail),
            subject: replySubject(lastInsurerMail.subject ?? "", claim.id),
          }
        : null,
    };
  })();
  const composeKnownDocIds = [...(rows ?? []).map((d) => d.id as string), ...(replacedRows ?? []).map((d) => d.id as string)];
  // The insurer the claim was sent to: the client's own on own_policy, the at-fault one otherwise.
  const sentToKey =
    claim.claim_type === "own_policy"
      ? claim.policy_insurer
      : ((claim as Record<string, unknown>).at_fault_insurer as string | null);
  const sentToLabel = sentToKey ? (INSURER_LABEL[sentToKey] ?? sentToKey) : null;
  // As a directory key (at_fault_insurer may hold the client's free text).
  const currentInsurer = matchInsurer(sentToKey);

  const imported = isImportedClaim(claim.summary_json);
  // "מחיקת תיק" is offered only while nothing went out; the route re-checks.
  const canDelete =
    deleteBlocker({
      handlingStatus: ((claim as Record<string, unknown>).handling_status as string | null) ?? null,
      checklistState,
      claimType: claim.claim_type,
      hasOutboundEmail: claimEmails.some((e) => e.direction === "outbound"),
      imported,
    }) === null;

  // A claim added after it was sent: the client gave everything long ago and was never
  // asked through the app — chasing them for documents would be noise.
  const chaseLabels = imported ? [] : chaseableLabels(blockingMissing);
  // The one due reminder for this claim (outbound queue); null falls back to the ad-hoc chase.
  const claimOpen = claim.status !== "closed" && claim.status !== "abandoned";
  const queue = agentRow && claimOpen
    ? await loadQueue(agentRow.id, origin, null, { claimId: claim.id })
    : null;
  const pendingSend = queue?.send.find((s) => s.claim_id === claim.id) ?? null;
  const { nextAction, badges } = deriveCockpit(
    {
      classificationNeedsAttention,
      classificationUnconfirmed: !confirmed,
      blocking: blockingMissing.map(({ key, label, kind }) => ({ key, label, kind })),
      chaseLabels,
      tasks: tasks.map(({ title, status, due_at, key }) => ({ title, status, due_at, key })),
      hasSendTab: !!submissionView,
      // Once the claim is with the insurer it waits on the insurer, not the client
      // (a claim added through "תיק קיים" has no client submission at all).
      awaitingClient: !claim.submitted_at && docs.length === 0 && !handlingEffective,
      claimClosed: claim.status === "closed",
      missingFieldCount: analysis?.missing.length ?? 0,
      hasGeneratedForm: forms.length > 0,
      nextMilestone: nextMilestone ? { key: nextMilestone.key, label: nextMilestone.label } : null,
      insurerLabel: claim.policy_insurer ? INSURER_LABEL[claim.policy_insurer] ?? claim.policy_insurer : null,
      docsCount: docs.length,
      handlingEffective,
      pendingInsurerEmail: claimEmails.some((e) =>
        isPendingEmail(e, { handlingEffective, closed: claim.status === "closed" }),
      ),
      // One short line: a note saved from an email may hold the whole message.
      docsRequestNote: noteHeadline(
        (summaryJson as { handling?: { docs_request?: { note?: string } } } | null)?.handling
          ?.docs_request?.note ?? null,
      ),
      // Milestones are excluded: on the settlement track route_approved is a
      // blocking milestone that can only be ticked AFTER the approval request
      // goes out, so counting it would make the prepare action unreachable.
      submissionReady:
        !!submissionView && blockingMissing.filter((b) => b.kind !== "milestone").length === 0,
      handlingOverdue:
        tasks.some(
          (t) =>
            t.status !== "done" &&
            t.key?.startsWith("follow_up") &&
            t.due_at &&
            new Date(t.due_at).getTime() <= now,
        ) ||
        (!!handlingChangedAt && now - new Date(handlingChangedAt).getTime() >= 14 * 86_400_000),
    },
    new Date(now),
  );

  return (
      <main className="mx-auto max-w-6xl p-6">
        <Link
          href="/dashboard"
          // Wide screens navigate back through the top bar's breadcrumb.
          className="mb-4 inline-block text-sm font-medium text-brand hover:underline lg:hidden"
        >
          → חזרה לתיקים
        </Link>
        {intakePending && (
          <IntakeConfirm
            claimId={claim.id}
            plate={(intakeRow?.plate as string | null) ?? null}
            photoCount={(rows ?? []).filter((r) => r.type === "car_photo").length}
            receivedAt={claim.created_at}
            targets={mergeTargets}
          />
        )}
        <CockpitTabs
          header={{
            claimId: claim.id,
            clientName: claim.client_name,
            clientPhone: claim.client_phone,
            urgent: !!claim.urgent,
            statusLabel: STATUS_LABEL[claim.status] ?? claim.status,
            statusBadgeClass: statusBadge,
            daysOpen,
            daysSinceActivity,
            summary: analysis?.summary ?? null,
            nextAction,
            chaseLabels,
            pendingSend,
            claimOpen,
            canDelete,
            fileCount: (rows ?? []).length + (formRows ?? []).length,
            uploadUrl: `${origin}/c/${claim.access_token}`,
            handlingEffective,
            handlingDays: handlingChangedAt
              ? Math.max(0, Math.floor((now - new Date(handlingChangedAt).getTime()) / 86_400_000))
              : handlingEffective
                ? daysSinceActivity
                : null,
            claimClosed: claim.status === "closed",
            demandAmount: amounts?.demand_amount ?? null,
            paidAmount: amounts?.paid_amount ?? null,
            currentInsurer,
          }}
          badges={badges}
          initialTab={initialTab}
          overview={
            <>
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
              {/* Side rail: the claim at a glance. First in the DOM so it leads on
                  narrow screens; placed after the main column on wide ones. */}
              <aside className="space-y-6 lg:order-last">
                <section className="rounded-2xl border border-zinc-200 bg-white p-5">
                  <h2 className="mb-1 text-base font-bold text-zinc-900">פרטי תיק</h2>
                  <dl className="divide-y divide-zinc-100 text-sm">
                    <div className="flex items-baseline justify-between gap-4 py-2.5">
                      <dt className="shrink-0 text-zinc-500">מסלול</dt>
                      <dd className="font-medium text-zinc-800">
                        {TYPE_LABEL[claim.claim_type] ?? claim.claim_type}
                        {confirmed && <span className="mr-1 text-green-600">✓</span>}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4 py-2.5">
                      <dt className="shrink-0 text-zinc-500">מבטח הלקוח</dt>
                      <dd className="font-medium text-zinc-800">
                        {claim.policy_insurer
                          ? INSURER_LABEL[claim.policy_insurer] ?? claim.policy_insurer
                          : "—"}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4 py-2.5">
                      <dt className="shrink-0 text-zinc-500">מסמכים בתיק</dt>
                      <dd className="font-medium text-zinc-800">{docs.length}</dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4 py-2.5">
                      <dt className="shrink-0 text-zinc-500">עדכון אחרון</dt>
                      <dd className={`font-medium ${
                          daysSinceActivity !== null && daysSinceActivity >= 4
                            ? "text-amber-700"
                            : "text-zinc-800"
                        }`}>
                        {daysSinceActivity === null
                          ? "—"
                          : daysSinceActivity === 0
                            ? "היום"
                            : `לפני ${daysSinceActivity} ימים`}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4 py-2.5">
                      <dt className="shrink-0 text-zinc-500">מוכנות</dt>
                      <dd className="font-medium text-zinc-800">
                        {readiness.done}/{readiness.total} פריטים לשליחה
                      </dd>
                    </div>
                  </dl>
                  {blockingMissing.length > 0 && (
                    <p className="mt-2 text-xs text-amber-700">
                      חסרים: {blockingMissing.map((b) => b.label).join(", ")}
                    </p>
                  )}
                </section>

                {amounts && <AmountsCard claimId={claim.id} amounts={amounts} />}

                {insurerNumbers && (
                  <InsurerNumbersCard
                    claimId={claim.id}
                    values={insurerNumbers.values}
                    suggested={insurerNumbers.suggested}
                  />
                )}

                <section>
                  <h2 className="mb-3 text-base font-bold text-zinc-900">
                    משימות
                    {openTasks.length > 0 && (
                      <span className="mr-1 text-sm font-normal text-zinc-400">({openTasks.length})</span>
                    )}
                  </h2>
                  <TasksPanel claimId={claim.id} tasks={tasks} />
                </section>
              </aside>

              <div className="min-w-0 space-y-6">
              {/* Once the claim is out, the conversation with the insurer is what moves:
                  it leads the column. Before that it sits below the collection work. */}
              {(claimEmails.length > 0 || !!nudge) && !!handlingEffective && (
                <ClaimTimeline
                  nudge={nudge}
                  emails={claimEmails}
                  events={timelineEvents}
                  now={new Date(now)}
                  claimId={claim.id}
                  insurerLabel={sentToLabel}
                  currentInsurer={currentInsurer}
                  handlingEffective={handlingEffective}
                  claimClosed={claim.status === "closed"}
                  demandAmount={amounts?.demand_amount ?? null}
                  paidSoFar={amounts?.paid_amount ?? null}
                  proposals={emailProposals}
                  evidenceOnClaim={evidenceOnClaim}
                  documents={composeDocuments}
                  composeSentCutoff={composeSentCutoff}
                  knownDocIds={composeKnownDocIds}
                  recipients={composeRecipients}
                  insurerAddresses={claimInsurerAddresses}
                  defaultRecipient={composeDefaultRecipient}
                  ccLabel={emailFeature?.claimsMailbox ?? null}
                />
              )}

              {classification && !confirmed && (
                <section>
                  <h2 className="mb-3 text-lg font-semibold text-zinc-900">סיווג התביעה</h2>
                  <ClaimTypeConfirm
                    claimId={claim.id}
                    currentType={claim.claim_type}
                    classification={classification}
                  />
                  {/* Context for the decision, below it — the same list leads the
                      form tab, where the fields are actually completed. */}
                  {analysis && analysis.missing.length > 0 && (
                    <div className="mt-3 rounded-xl border border-zinc-200 bg-white p-4 text-sm">
                      <span className="font-medium text-zinc-800">חסר / לא ברור:</span>
                      <ul className="mr-4 mt-1 list-disc text-zinc-600">
                        {analysis.missing.map((m, i) => (
                          <li key={i}>{m}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {claim.claim_type === "third_party_report" && (
                <NoRepairToggle claimId={claim.id} initial={!!claim.no_repair} />
              )}

              <ChecklistPanel
                claimId={claim.id}
                claimType={claim.claim_type}
                initialItems={checklistItems}
                docUrls={docUrlByType}
                docCounts={docCountByType}
                licenceOneSide={oneSidedLicence}
                consentFormAvailable={consentFormAvailable}
                view="core"
              />

              <ChecklistPanel
                claimId={claim.id}
                claimType={claim.claim_type}
                initialItems={checklistItems}
                docUrls={docUrlByType}
                docCounts={docCountByType}
                licenceOneSide={oneSidedLicence}
                consentFormAvailable={consentFormAvailable}
                view="rest"
              />

              {appraiserSuggestion && formClaimData && (
                <AppraiserSuggestion
                  claimId={claim.id}
                  suggestion={appraiserSuggestion}
                  formData={formClaimData}
                />
              )}

              {claim.status !== "closed" && <DocDropZone claimId={claim.id} />}

              <AgentDocUpload claimId={claim.id} />

              <ChecklistPanel
                claimId={claim.id}
                claimType={claim.claim_type}
                initialItems={checklistItems}
                view="milestones"
              />

              <section>
                <h2 className="mb-3 text-lg font-semibold text-zinc-900">
                  הערות סוכן
                  {notes.length > 0 && (
                    <span className="mr-1 text-sm font-normal text-zinc-400">
                      ({notes.length})
                    </span>
                  )}
                </h2>
                <NotesPanel claimId={claim.id} notes={notes} />
              </section>

              {claimEmails.length > 0 && !handlingEffective && (
                <ClaimTimeline
                  emails={claimEmails}
                  events={timelineEvents}
                  now={new Date(now)}
                  claimId={claim.id}
                  insurerLabel={sentToLabel}
                  currentInsurer={currentInsurer}
                  handlingEffective={handlingEffective}
                  claimClosed={claim.status === "closed"}
                  demandAmount={amounts?.demand_amount ?? null}
                  paidSoFar={amounts?.paid_amount ?? null}
                  proposals={emailProposals}
                  evidenceOnClaim={evidenceOnClaim}
                  documents={composeDocuments}
                  composeSentCutoff={composeSentCutoff}
                  knownDocIds={composeKnownDocIds}
                  recipients={composeRecipients}
                  insurerAddresses={claimInsurerAddresses}
                  defaultRecipient={composeDefaultRecipient}
                  ccLabel={emailFeature?.claimsMailbox ?? null}
                />
              )}

              {classification && confirmed && (
                <details>
                  <summary className="inline-block cursor-pointer list-none rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 marker:content-none hover:bg-zinc-50">
                    שינוי סיווג התביעה
                  </summary>
                  <div className="mt-3">
                    <ClaimTypeConfirm
                      claimId={claim.id}
                      currentType={claim.claim_type}
                      classification={classification}
                    />
                  </div>
                </details>
              )}
              </div>
              </div>
            </>
          }
          send={
            submissionView ? (
              <SubmissionPanel
                claimId={claim.id}
                submission={submissionView}
                insurers={insurerOptions.map((o) => ({
                  ...o,
                  address: INSURER_DIRECTORY[o.key]
                    ? claimsAddress(
                        INSURER_DIRECTORY[o.key],
                        claim.claim_type === "own_policy" ? "own_policy" : "third_party",
                      )
                    : null,
                }))}
                saveInsurerOnChange={claim.claim_type === "third_party_report"}
                demandDefault={
                  amounts?.demand_amount ??
                  (claim.claim_type === "third_party_report"
                    ? computeDamageTotals(formClaimData?.damages)?.total ?? null
                    : null)
                }
                missing={blockingMissing.filter((b) => b.kind !== "milestone").map((b) => b.label)}
                direct={{
                  enabled: !!emailFeature,
                  fromAddress: emailFeature?.address ?? null,
                  ccAddress: emailFeature?.claimsMailbox ?? null,
                }}
              />
            ) : null
          }
          form={
            <>
              <section>
                <h2 className="mb-3 text-lg font-semibold text-zinc-900">
                  הודעה על תאונה
                </h2>

                {forms.length > 0 && (
                  <ul className="mb-3 space-y-2">
                    {forms.map((f) => (
                      <li
                        key={f.id}
                        className="rounded-xl border border-green-200 bg-green-50 px-4 py-3"
                      >
                        <div className="text-sm text-zinc-700">
                          <span className="ml-1">📄</span>
                          טופס ממולא
                          {f.insurer && ` — ${INSURER_LABEL[f.insurer] ?? f.insurer}`}
                        </div>
                        <div className="mt-1 flex items-center justify-between">
                          <span className="text-xs text-zinc-400">
                            {new Date(f.created_at).toLocaleDateString("he-IL")}
                          </span>
                          {f.url ? (
                            <a
                              href={f.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-sm font-medium text-blue-600 hover:underline"
                            >
                              פתח / הורד ↗
                            </a>
                          ) : (
                            <span className="text-xs text-red-500">קישור לא זמין</span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {/* Manual fill / regenerate — for untemplated insurers, older claims,
                    or after the claim data was edited. */}
                <FormGenerator
                  claimId={claim.id}
                  hasData={!!(claim.summary_json as { collected?: unknown } | null)?.collected}
                  hasStoredForm={forms.length > 0}
                  insurers={insurerOptions}
                  defaultInsurer={claim.policy_insurer}
                />
              </section>

              {claim.claim_type === "third_party_report" && (
                <DemandFormPanel
                  // Remount when the resolved addressee changes so the select re-prefills.
                  key={demandAddresseeKey ?? ""}
                  claimId={claim.id}
                  latest={
                    demandFormRows[0]
                      ? {
                          url: urlByPath.get(demandFormRows[0].storage_path) ?? null,
                          createdAt: demandFormRows[0].created_at,
                        }
                      : null
                  }
                  senderMissing={!agentRow?.name?.trim()}
                  addresseeKey={demandAddresseeKey}
                  hasUploadedDemand={(rows ?? []).some((r) => r.type === "demand_form")}
                  repairUnpriced={!isRepairPriced(effectiveClaimData(formSummary))}
                  insurerOptions={Object.entries(INSURER_DIRECTORY).map(([key, e]) => ({
                    key,
                    label: e.label,
                  }))}
                />
              )}

              {formClaimData && (
                <section className="rounded-2xl border border-zinc-200 bg-white p-5">
                  <h2 className="mb-4 text-lg font-semibold text-zinc-900">
                    עריכת שדות הטופס
                    {formDataEdited && (
                      <span className="mr-2 rounded bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800">
                        נערך
                      </span>
                    )}
                  </h2>
                  <p className="mb-4 text-sm text-zinc-500">
                    השלמת שדות חסרים או תיקון שדות לפני מילוי הטופס. בשמירה, הטופס
                    שכבר נמצא בתיק מתמלא מחדש מהשדות השמורים.
                  </p>
                  <FormFieldEditor
                    key={amountsAppliedCount}
                    claimId={claim.id}
                    initial={formClaimData}
                    missing={analysis?.missing ?? []}
                    edited={formDataEdited}
                    claimType={claim.claim_type}
                    insurer={claim.policy_insurer}
                  />
                </section>
              )}
            </>
          }
          files={
            <>
              {!shareErr && (
                <ShareWithAppraiser
                  claimId={claim.id}
                  share={shareRow ? { url: shareUrl(origin, shareRow.token), expiresAt: shareRow.expires_at } : null}
                  photoCount={(rows ?? []).filter((r) => r.type === "car_photo").length}
                  closed={claim.status === "closed"}
                />
              )}
              <ClaimDocuments
                claimId={claim.id}
                docs={docs}
                replaced={(replacedRows ?? []).map((r) => ({
                  id: r.id, type: r.type, uploaded_at: r.uploaded_at, url: urlByPath.get(r.storage_path) ?? null,
                }))}
                closed={claim.status === "closed"}
              />
            </>
          }
        />
      </main>
  );
}
