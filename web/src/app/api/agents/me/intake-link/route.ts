import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { serverError } from "@/lib/observability/report";

const WHERE = "/api/agents/me/intake-link";

// The agents table has no update policy: writes go through the service client,
// keyed strictly on the authenticated user's id (same as /api/agents/me).
async function setToken(token: string | null) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { data, error } = await createServiceClient()
    .from("agents")
    .update({ intake_token: token })
    .eq("auth_user_id", user.id)
    .select("intake_token")
    .maybeSingle();
  if (error) return serverError(WHERE, error);
  if (!data) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json({ ok: true, token: data.intake_token });
}

// POST — issue the workshop's capture link, or replace it: the old one stops working.
export async function POST() {
  return setToken(randomBytes(24).toString("hex"));
}

// DELETE — turn the capture link off.
export async function DELETE() {
  return setToken(null);
}
