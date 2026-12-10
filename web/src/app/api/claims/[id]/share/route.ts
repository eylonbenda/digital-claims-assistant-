import { createClient } from "@/lib/supabase/server";
import { serverError } from "@/lib/observability/report";
import { shareExpiry } from "@/lib/shares/share";

const WHERE = "/api/claims/[id]/share";

// Both handlers run on the session client: the claim_shares policy
// (claim_belongs_to_me) is what proves the claim is this business's.

// POST /api/claims/[id]/share — issue the appraiser link. One active link per
// claim: an earlier one stops working, so "create again" is also "rotate".
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { data: claim } = await supabase.from("claims").select("id, status").eq("id", id).single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });
  if (claim.status === "closed") return Response.json({ error: "claim is closed" }, { status: 409 });

  const now = new Date();
  // Only the clerk's previous link: one the workshop sent from the capture screen
  // (doc_ids set, migration 023) is the appraiser's and keeps working.
  const { error: revokeErr } = await supabase
    .from("claim_shares")
    .update({ revoked_at: now.toISOString() })
    .eq("claim_id", id)
    .is("revoked_at", null)
    .is("doc_ids", null);
  if (revokeErr) return serverError(WHERE, revokeErr, { claimId: id, step: "revoke previous" });

  const { data: share, error } = await supabase
    .from("claim_shares")
    .insert({ claim_id: id, expires_at: shareExpiry(now).toISOString() })
    .select("token, expires_at")
    .single();
  if (error || !share) return serverError(WHERE, error ?? "share insert returned no row", { claimId: id, step: "insert" });

  return Response.json({ ok: true, token: share.token, expires_at: share.expires_at });
}

// DELETE /api/claims/[id]/share — every link on the claim stops working at once,
// including ones the workshop sent from the capture screen. Allowed on a closed
// claim too: closing a claim is no reason to leave a link open.
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { data: claim } = await supabase.from("claims").select("id").eq("id", id).single();
  if (!claim) return Response.json({ error: "not found" }, { status: 404 });

  const { error } = await supabase
    .from("claim_shares")
    .update({ revoked_at: new Date().toISOString() })
    .eq("claim_id", id)
    .is("revoked_at", null);
  if (error) return serverError(WHERE, error, { claimId: id, step: "revoke" });

  return Response.json({ ok: true });
}
