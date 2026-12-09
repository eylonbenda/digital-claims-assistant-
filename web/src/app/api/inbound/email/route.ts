import { after } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runEmailProposal } from "@/lib/email/propose-run";
import { OUTBOUND_MAX_BYTES, overBudget } from "@/lib/email/budget";
import { FORWARD_HEADER } from "@/lib/email/classify";
import { emailConfig, type EmailConfig } from "@/lib/email/config";
import { recordDeliveryFailure } from "@/lib/email/failure";
import { FILES_IN_APP_NOTE, alreadyHasIt, planForward, type ForwardStatus } from "@/lib/email/forward";
import { markCompletionsFromBusinessReply } from "@/lib/email/business-reply-apply";
import { ingestInbound, type IngestResult } from "@/lib/email/ingest";
import { readDeliveryFailure, readInbound, sendEmail, verifyWebhook } from "@/lib/email/provider";
import { supabaseEmailStore, supabaseFailureStore, supabaseForwardStore } from "@/lib/email/store";
import type { InboundEmail } from "@/lib/email/types";
import { insurerDomains } from "@/lib/submission/directory";
import { reportError, serverError } from "@/lib/observability/report";

const WHERE = "/api/inbound/email";

// Sends the business a copy of a message that was just stored, so the mailbox the
// clerk works from stays complete. Marked with FORWARD_HEADER so it is never
// ingested and copied again.
async function forwardCopy(
  cfg: EmailConfig,
  email: InboundEmail,
  stored: Extract<IngestResult, { outcome: "stored" }>,
): Promise<ForwardStatus> {
  if (alreadyHasIt(email, stored.claimsMailbox)) return "already_has_it";
  const plan = planForward(email, stored.claimsMailbox, cfg.inboundDomain, stored.alias);
  if (!plan) return "no_mailbox";
  const tooLarge = overBudget(stored.files.map((f) => f.content.byteLength), OUTBOUND_MAX_BYTES);
  await sendEmail(cfg, {
    ...plan,
    text: tooLarge ? `${plan.text}\n\n${FILES_IN_APP_NOTE}` : plan.text,
    headers: { [FORWARD_HEADER]: "1" },
    attachments: tooLarge ? [] : stored.files,
  });
  return "sent";
}

export const runtime = "nodejs";
// Fetching the message and its attachments, then storing them, within one request.
export const maxDuration = 60;

// POST /api/inbound/email — the mail provider's webhook. Not session-authenticated:
// the provider's signature is the only credential, and it is checked on the raw body
// before anything is read from it.
//
// Status codes are the contract with the provider's retry logic: 200 means "done,
// do not send again" (stored, a duplicate, our own mail, an address nobody owns, an
// event we do not handle); anything else means "send it again".
export async function POST(request: Request) {
  const cfg = emailConfig();
  if (!cfg) return Response.json({ error: "email is not configured" }, { status: 503 });

  const rawBody = await request.text();
  const event = verifyWebhook(cfg, rawBody, request.headers);
  if (!event) return Response.json({ error: "invalid signature" }, { status: 401 });

  // A send that bounced or failed: flag it and give the clerk a task.
  const failure = readDeliveryFailure(event);
  if (failure) {
    try {
      const outcome = await recordDeliveryFailure(failure.providerId, supabaseFailureStore(createServiceClient()));
      return Response.json({ ok: true, outcome });
    } catch (err) {
      return serverError(WHERE, err, { emailId: failure.providerId });
    }
  }

  if (event.type !== "email.received") return Response.json({ ok: true, ignored: event.type });

  try {
    const email = await readInbound(cfg, event);
    if (!email) return Response.json({ ok: true, ignored: event.type });

    const result = await ingestInbound(email, supabaseEmailStore(createServiceClient()), {
      inboundDomain: cfg.inboundDomain,
      insurerDomains: insurerDomains(),
    });
    if (result.outcome === "unknown_alias") {
      // Retrying cannot fix an address nobody owns; say so in the logs and move on.
      console.warn("inbound email: no business for the recipient address — message not stored");
    }
    if (result.outcome === "stored") {
      // The message is stored. A copy that fails must not fail the request: the
      // provider would redeliver, and the retry would only be dropped as a duplicate.
      let status: ForwardStatus;
      try {
        status = await forwardCopy(cfg, email, result);
      } catch (err) {
        status = "failed";
        await reportError(WHERE, err, { emailId: event.data.email_id, step: "forward" });
      }
      // Shown on the email so a copy that never reached the clerk is not silent.
      // Best effort: before migration 017 the column is missing, and that must
      // not fail a message that is already stored.
      try {
        await supabaseForwardStore(createServiceClient()).setForwardStatus(result.emailId, status);
      } catch (err) {
        console.error(
          `inbound email: forward status not recorded (${err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)}) — check that migration 017_claim_email_forward.sql has been applied`,
        );
      }
      // The clerk answered from her own mailbox with the files the insurer asked
      // for: the claim goes back to "sent". Best effort, like the copy above.
      if (result.kind === "business" && result.claimId) {
        try {
          await markCompletionsFromBusinessReply(createServiceClient(), {
            claimId: result.claimId,
            emailId: result.emailId,
          });
        } catch (err) {
          await reportError(WHERE, err, { claimId: result.claimId, step: "completions" });
        }
      }
      // The AI proposal for the clerk, after the response: it must never hold or fail
      // the webhook. runEmailProposal decides eligibility and never throws.
      if (result.claimId) {
        const claimId = result.claimId;
        const emailId = result.emailId;
        after(() => runEmailProposal(createServiceClient(), { claimId, emailId }));
      }
    }
    return Response.json({ ok: true, outcome: result.outcome });
  } catch (err) {
    // Includes a missing claim_emails table: if this keeps failing, check that
    // migration 013_claim_emails.sql has been applied to this database.
    return serverError(WHERE, err, { emailId: event.data.email_id });
  }
}
