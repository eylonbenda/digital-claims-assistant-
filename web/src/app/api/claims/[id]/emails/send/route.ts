import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { buildSubmission, loadSubmissionSource } from "@/lib/submission/build";
import { docLabel } from "@/lib/claims/doc-labels";
import { effectiveHandling } from "@/lib/handling/effective";
import { planHandlingUpdate } from "@/lib/handling/apply";
import { applyHandlingPlan } from "@/lib/handling/persist";
import { downloadClaimFiles } from "@/lib/email/claim-files";
import { planClaimEmail, type ClaimEmailMode } from "@/lib/email/compose-send";
import { loadAllowedRecipients } from "@/lib/email/business-reply-apply";
import { emailConfig } from "@/lib/email/config";
import { EMAIL_COPY } from "@/lib/email/copy";
import { loadClaimEmails } from "@/lib/email/load";
import { HANDLED_REPLIED } from "@/lib/email/pending";
import { DuplicateSendError, sendEmail } from "@/lib/email/provider";
import { SEND_ERROR } from "@/lib/email/send";
import { reportError } from "@/lib/observability/report";
import type { ClaimType } from "@/lib/tasks/types";
import { activeDocuments } from "@/lib/claims/active-documents";
import { AWAITING_INSURER, followUpKeyFor } from "@/lib/handling/followup";
import { EV_INSURER_NUDGED, NUDGE_AFTER_DAYS } from "@/lib/handling/nudge";

const WHERE = "/api/claims/[id]/emails/send";
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
// A client-generated uuid per open form; it ends up in a provider header, so keep it plain.
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

// Downloading the files and handing them to the provider can take a while.
export const maxDuration = 60;

type Completions = "applied" | "skipped" | "not_requested";

// The Message-ID is derived from (claim, key), not random: a retry of the same form
// produces the same payload, so the provider's idempotency key returns the first send.
function stableId(claimId: string, key: string): string {
  const h = createHash("sha256").update(`${claimId}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// POST /api/claims/[id]/emails/send
// Body: { replyTo?: emailId, recipient?: string, body: string, documentIds: string[],
//         completions?: boolean,
//         nudge?: boolean,        // a reminder to a silent insurer (lib/handling/nudge.ts)
//         idempotencyKey: string,  // ONE per open form — see the contract below
//         confirmed: true }
// A reply to an insurer's email on the claim, or a new email to an address already on
// it, from the business's system address. Spec:
// docs/superpowers/specs/2026-11-30-reply-from-claim-design.md §2.
//
// Idempotency-key contract (the client must follow it, or a retry can double-send):
// - The client mints one key when the form opens and keeps it across every retry AND
//   every edit, until a 200. Never mint a new key after a 502: a timeout or lost
//   response reads as 502 although the insurer may already have the mail, and only
//   the same key lets the provider (Resend, 24h) recognise the retry.
// - 409 duplicateSend means "may already have been sent — refresh", never "not sent".
//   It comes from the email_sent event (10 min), the provider refusing a reused key,
//   or the provider replaying an earlier send that is already recorded.
// - A failed duplicate-check read fails open; Resend's idempotency key is the backstop.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const cfg = emailConfig();
  if (!cfg) return Response.json({ error: "email not configured" }, { status: 503 });

  const body = await request.json().catch(() => null);
  const isReply = typeof body?.replyTo === "string" && body.replyTo !== "";
  const isNew = typeof body?.recipient === "string" && body.recipient !== "";
  if (
    !body ||
    body.confirmed !== true ||
    typeof body.body !== "string" ||
    !Array.isArray(body.documentIds) ||
    !body.documentIds.every((d: unknown) => typeof d === "string") ||
    typeof body.idempotencyKey !== "string" ||
    !KEY_RE.test(body.idempotencyKey) ||
    isReply === isNew ||
    (body.completions !== undefined && typeof body.completions !== "boolean") ||
    (body.nudge !== undefined && typeof body.nudge !== "boolean")
  ) {
    return Response.json(
      { error: "replyTo or recipient (one), body, documentIds, idempotencyKey and confirmed: true required" },
      { status: 400 },
    );
  }
  const key: string = body.idempotencyKey;
  const documentIds = [...new Set(body.documentIds as string[])];

  // RLS-scoped: a claim of another business reads as missing.
  const { data: claim } = await supabase
    .from("claims")
    .select("id, handling_status, checklist_state, claim_type, status, summary_json")
    .eq("id", id)
    .maybeSingle();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  const { data: me, error: meErr } = await supabase
    .from("agents")
    .select("id, name, claims_mailbox, inbound_alias")
    .eq("auth_user_id", user.id)
    .maybeSingle();
  // A failed read here is migration 013 not applied: the feature is off, not broken.
  if (meErr || !me) return Response.json({ error: "email not configured" }, { status: 503 });

  // The recipients the server allows: addresses already on the claim, never the client's word.
  const emails = await loadClaimEmails(supabase, id);
  if (!emails) return Response.json({ error: "email not configured" }, { status: 503 });
  const allowed = await loadAllowedRecipients(supabase, id, emails);

  const checklistState = (claim.checklist_state as Record<string, boolean> | null) ?? {};
  const claimType = claim.claim_type as ClaimType;
  const handlingStatus = (claim.handling_status as string | null) ?? null;
  const effective = effectiveHandling(handlingStatus, checklistState, claimType);
  if (!effective) return Response.json({ error: EMAIL_COPY.notSentYet }, { status: 400 });

  let mode: ClaimEmailMode;
  if (isReply) {
    // Only an inbound email on this claim from the insurer's side can be answered.
    const src = emails.find((e) => e.id === body.replyTo);
    if (!src || src.direction !== "inbound" || src.kind === "business") {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    mode = { reply: src };
  } else {
    const subSrc = await loadSubmissionSource(supabase, id, user.id);
    const subject = subSrc ? buildSubmission(subSrc).submission?.subject : undefined;
    if (!subject) return Response.json({ error: SEND_ERROR.noSubmission }, { status: 400 });
    mode = { new: { recipient: body.recipient as string, subject } };
  }

  // Every file must be this claim's (RLS-scoped read, filtered by claim).
  let docRows: { id: string; type: string; storage_path: string; mime: string | null }[] = [];
  if (documentIds.length) {
    const { data } = await activeDocuments(supabase
      .from("claim_documents")
      .select("id, type, storage_path, mime"))
      .eq("claim_id", id)
      .in("id", documentIds);
    docRows = (data ?? []) as typeof docRows;
    if (docRows.length !== documentIds.length) {
      return Response.json({ error: EMAIL_COPY.documentNotOnClaim }, { status: 400 });
    }
  }
  // In the clerk's order; same-type files are numbered so their names do not collide.
  const byId = new Map(docRows.map((d) => [d.id, d]));
  const ordered = documentIds.map((d) => byId.get(d)!);
  const perType = new Map<string, number>();
  ordered.forEach((d) => perType.set(d.type, (perType.get(d.type) ?? 0) + 1));
  const seen = new Map<string, number>();
  const items = ordered.map((d) => {
    const n = perType.get(d.type)!;
    const i = (seen.get(d.type) ?? 0) + 1;
    seen.set(d.type, i);
    return {
      label: n > 1 ? `${docLabel(d.type)} (${i}/${n})` : docLabel(d.type),
      storagePath: d.storage_path,
      mime: d.mime,
    };
  });

  const planInput = {
    claimId: id,
    business: {
      name: (me.name as string | null) ?? null,
      claimsMailbox: (me.claims_mailbox as string | null) ?? null,
      inboundAlias: (me.inbound_alias as string | null) ?? null,
    },
    inboundDomain: cfg.inboundDomain,
    mode,
    allowed,
    body: body.body as string,
    newId: () => stableId(id, key),
  };

  // Everything that can refuse the send is checked before a single byte is fetched.
  const early = planClaimEmail({ ...planInput, sizes: [] });
  if ("error" in early) return Response.json({ error: early.error }, { status: 400 });

  // The same form sent twice (a double click, a retry after a lost response).
  const { data: dup } = await supabase
    .from("claim_events")
    .select("id")
    .eq("claim_id", id)
    .eq("type", "email_sent")
    .eq("payload_json->>idempotency_key", key)
    .gte("created_at", new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString())
    .limit(1);
  if (dup?.length) return Response.json({ error: EMAIL_COPY.duplicateSend }, { status: 409 });

  const svc = createServiceClient();
  const downloaded = await downloadClaimFiles(svc, items);
  if ("missing" in downloaded) {
    await reportError(WHERE, downloaded.error, { claimId: id });
    return Response.json({ error: EMAIL_COPY.attachmentMissing }, { status: 500 });
  }
  const files = downloaded.files;

  const plan = planClaimEmail({ ...planInput, sizes: files.map((f) => f.content.byteLength) });
  if ("error" in plan) return Response.json({ error: plan.error }, { status: 400 });

  let providerId: string;
  try {
    ({ providerId } = await sendEmail(cfg, {
      from: plan.from,
      to: plan.to,
      cc: plan.cc,
      replyTo: plan.replyTo,
      subject: plan.subject,
      text: plan.text,
      headers: plan.headers,
      attachments: files.map(({ filename, content }) => ({ filename, content })),
      idempotencyKey: `claim-email/${id}/${key}`,
    }));
  } catch (err) {
    await reportError(WHERE, err, { claimId: id });
    // The provider already holds this key: an earlier attempt may well have gone out.
    if (err instanceof DuplicateSendError) {
      return Response.json({ error: EMAIL_COPY.duplicateSend }, { status: 409 });
    }
    // Usually nothing went out, but a lost response looks the same: nothing is
    // recorded, and the client retries with the SAME key (contract above).
    return Response.json({ error: EMAIL_COPY.sendFailed }, { status: 502 });
  }

  // From here on the message is with the insurer. A failure below must not read as
  // "not sent" — that would invite a second send.
  const now = new Date();
  const { data: row, error: rowErr } = await svc
    .from("claim_emails")
    .insert({
      agent_id: me.id,
      claim_id: id,
      direction: "outbound",
      kind: "business",
      provider_id: providerId,
      message_id: plan.messageId,
      in_reply_to: plan.inReplyTo,
      from_addr: plan.replyTo,
      to_addrs: [plan.to],
      cc_addrs: plan.cc,
      subject: plan.subject,
      text_body: plan.text,
      received_at: now.toISOString(),
    })
    .select("id")
    .single();
  // provider_id is unique (013). A clash means the provider replayed an earlier send
  // of this key (its window is 24h, ours 10 min) and that send is already recorded:
  // a duplicate, not a failure — no second event, nothing to report.
  if ((rowErr as { code?: string } | null)?.code === "23505") {
    return Response.json({ error: EMAIL_COPY.duplicateSend }, { status: 409 });
  }
  const emailId = (row?.id as string | undefined) ?? null;
  if (rowErr || !emailId) await reportError(WHERE, rowErr ?? new Error("no row id"), { claimId: id, step: "record" });

  if (emailId && files.length) {
    // The claim's own files, not copies: the outbound bubble only shows their count.
    const { error } = await svc.from("claim_email_attachments").insert(
      files.map((f) => ({
        email_id: emailId,
        filename: f.filename,
        mime: f.source.mime ?? null,
        size_bytes: f.content.byteLength,
        storage_path: f.source.storagePath,
      })),
    );
    if (error) await reportError(WHERE, error, { claimId: id, step: "attachments" });
  }

  // Recorded even when the row is not: it is what refuses a second send of this form.
  const { error: evErr } = await svc.from("claim_events").insert({
    claim_id: id,
    type: "email_sent",
    payload_json: { idempotency_key: key, email_id: emailId },
  });
  if (evErr) await reportError(WHERE, evErr, { claimId: id, step: "event" });

  // Compare-and-set on "still unhandled": a status already set from it stays.
  if ("reply" in mode) {
    const { error } = await svc
      .from("claim_emails")
      .update({ handled_at: now.toISOString(), handled_as: HANDLED_REPLIED })
      .eq("id", mode.reply.id)
      .is("handled_at", null);
    if (error) await reportError(WHERE, error, { claimId: id, step: "email_handled" });
  }

  if (!emailId) return Response.json({ error: EMAIL_COPY.claimSendNotRecorded, sent: true }, { status: 500 });

  // A reminder to a silent insurer: counted (the next one reads "פנייה חוזרת"), and the
  // follow-up moves a week on, so the claim comes back if this one goes unanswered too.
  // Best-effort — the mail is out either way.
  if (body.nudge === true) {
    const { error: nudgeErr } = await svc.from("claim_events").insert({
      claim_id: id,
      type: EV_INSURER_NUDGED,
      payload_json: { email_id: emailId },
    });
    if (nudgeErr) await reportError(WHERE, nudgeErr, { claimId: id, step: "nudge_event" });
    const followUpKey = followUpKeyFor(claimType);
    if (followUpKey && AWAITING_INSURER.has(effective)) {
      const { error: taskErr } = await svc
        .from("tasks")
        .update({ due_at: new Date(now.getTime() + NUDGE_AFTER_DAYS * 86_400_000).toISOString() })
        .eq("claim_id", id)
        .eq("key", followUpKey)
        .neq("status", "done");
      if (taskErr) await reportError(WHERE, taskErr, { claimId: id, step: "nudge_follow_up" });
    }
  }

  // The completions the insurer asked for went out: back to "sent", through the same
  // write path as PATCH /api/claims/[id]/handling. Never an error — the mail is out.
  let completions: Completions = "not_requested";
  if (body.completions === true && files.length && effective === "docs_requested") {
    completions = "skipped";
    try {
      const { data: allDocs } = await activeDocuments(supabase.from("claim_documents").select("type")).eq("claim_id", id);
      const handling = planHandlingUpdate({
        to: "sent",
        current: { handling_status: handlingStatus, checklist_state: checklistState, claim_type: claimType, status: claim.status as string },
        docs: (allDocs ?? []).map((d) => ({ type: d.type as string })),
        now,
      });
      if ("error" in handling) {
        await reportError(WHERE, new Error(handling.error), { claimId: id, step: "completions" });
      } else {
        const result = await applyHandlingPlan(
          svc,
          {
            id,
            handling_status: handlingStatus,
            checklist_state: (claim.checklist_state as Record<string, boolean> | null) ?? null,
            claim_type: claimType,
            status: claim.status as string,
            summary_json: claim.summary_json,
          },
          handling,
          { emailId: null, where: WHERE },
        );
        if (result.ok) completions = "applied";
        else if (!("conflict" in result)) await reportError(WHERE, result.error, { claimId: id, step: "completions" });
      }
    } catch (err) {
      await reportError(WHERE, err, { claimId: id, step: "completions" });
    }
  }

  return Response.json({ ok: true, emailId, completions });
}
