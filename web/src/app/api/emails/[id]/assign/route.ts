import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { runEmailProposal } from "@/lib/email/propose-run";
import { createServiceClient } from "@/lib/supabase/service";
import { reportError, serverError } from "@/lib/observability/report";
import { markCompletionsFromBusinessReply } from "@/lib/email/business-reply-apply";
import { EMAIL_COPY } from "@/lib/email/copy";
import { canUnassign } from "@/lib/email/pending";

// POST /api/emails/[id]/assign
// Body: { claim_id: string }
// Files an unmatched inbound message on one of the business's claims. Both ids are
// probed through the user's client, so RLS decides what this user may touch; the
// write itself needs the service client (claim_emails has no update policy).
// The after() email analysis is a model call — same budget as the other AI routes.
export const maxDuration = 60;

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

  const body = await request.json().catch(() => null);
  const claimId = body && typeof body.claim_id === "string" ? body.claim_id : null;
  if (!claimId) return Response.json({ error: "claim_id (string) required" }, { status: 400 });

  const { data: email } = await supabase
    .from("claim_emails")
    .select("id, claim_id")
    .eq("id", id)
    .maybeSingle();
  if (!email) return Response.json({ error: "not found" }, { status: 404 });
  if (email.claim_id) return Response.json({ error: "המייל כבר משויך לתיק" }, { status: 409 });

  const { data: claim } = await supabase.from("claims").select("id").eq("id", claimId).maybeSingle();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  // Compare-and-set on "still unfiled": two tabs assigning the same message → 409.
  const svc = createServiceClient();
  const { error, count } = await svc
    .from("claim_emails")
    .update({ claim_id: claimId, match_method: "manual" }, { count: "exact" })
    .eq("id", id)
    .is("claim_id", null);
  if (error) return serverError("/api/emails/[id]/assign", error, { emailId: id, claimId });
  if (!count) return Response.json({ error: "המייל כבר משויך לתיק" }, { status: 409 });

  // A business reply that never matched a claim on arrival (its subject lacked the
  // short id) gets the same completions check the inbound webhook runs. Best effort:
  // the message is filed either way.
  try {
    await markCompletionsFromBusinessReply(svc, { claimId, emailId: id });
  } catch (err) {
    await reportError("/api/emails/[id]/assign", err, { emailId: id, claimId, step: "completions" });
  }

  // The AI proposal for the clerk, now that the email is on a claim. After the
  // response; runEmailProposal decides eligibility and never throws.
  after(() => runEmailProposal(svc, { claimId, emailId: id }));

  return Response.json({ ok: true });
}

// DELETE /api/emails/[id]/assign
// Takes an inbound message off its claim and back to the inbox — the way out of a
// wrong filing, the clerk's or the system's. Not for a message the claim's status
// was set from: that message is the record of why the status changed.
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  // RLS probe: null when the message is not this business's.
  const { data: email } = await supabase
    .from("claim_emails")
    .select("id, claim_id, direction, handled_as")
    .eq("id", id)
    .maybeSingle();
  if (!email || email.direction !== "inbound") return Response.json({ error: "not found" }, { status: 404 });
  if (!email.claim_id) return Response.json({ error: EMAIL_COPY.unassignGone }, { status: 409 });
  if (!canUnassign(email)) return Response.json({ error: EMAIL_COPY.unassignStatusSet }, { status: 409 });

  // Compare-and-set on the claim it was read on. The decision goes with the filing:
  // on its next claim the message is undecided again.
  const svc = createServiceClient();
  const { error, count } = await svc
    .from("claim_emails")
    .update({ claim_id: null, match_method: null, handled_at: null, handled_as: null }, { count: "exact" })
    .eq("id", id)
    .eq("claim_id", email.claim_id);
  if (error) return serverError("/api/emails/[id]/assign", error, { emailId: id });
  if (!count) return Response.json({ error: EMAIL_COPY.unassignGone }, { status: 409 });

  return Response.json({ ok: true });
}
