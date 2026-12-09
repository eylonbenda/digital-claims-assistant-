import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { templates, fillForm } from "@/lib/formfill";
import type { Template } from "@/lib/formfill/engine";
import { effectiveClaimData, garageNameDefault, type ClaimSummaryJson } from "@/lib/formfill/effective";
import { storeAccidentNotice } from "@/lib/formfill/store";
import { reportError } from "@/lib/observability/report";

export const runtime = "nodejs"; // needs fs to read the template PDF + font

function resolve(insurer: string): Template | undefined {
  return templates[insurer as keyof typeof templates];
}

// Archive into the case file (latest per insurer). Best-effort: a storage hiccup must not
// fail the agent's download.
async function persistForm(claimId: string, insurer: string, pdf: Uint8Array) {
  try {
    await storeAccidentNotice(createServiceClient(), claimId, insurer, pdf);
  } catch (e) {
    await reportError("/api/claims/[id]/form/[insurer]", e, { claimId, insurer, step: "persist" });
  }
}

// GET — agent-side: fill the chosen insurer's accident-notice form from the claim's
// stored collected data. Auth-gated; RLS scopes the read to the agent's own claims.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; insurer: string }> }
) {
  const { id, insurer } = await params;

  const template = resolve(insurer);
  if (!template) {
    return Response.json(
      { error: `unknown insurer: ${insurer}`, available: Object.keys(templates) },
      { status: 404 }
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  // RLS scopes this to the agent's own claims — a foreign id returns null.
  const { data: claim } = await supabase
    .from("claims")
    .select("id, summary_json")
    .eq("id", id)
    .single();

  if (!claim) return Response.json({ error: "claim not found" }, { status: 404 });

  // A garage's own name pre-fills garage.name (only until the form is edited). Errors
  // (e.g. migration 014 not applied yet) just mean no default.
  const { data: business } = await supabase
    .from("agents")
    .select("name, kind")
    .eq("auth_user_id", user.id)
    .maybeSingle();

  // Prefer the agent's edited form_data; fall back to the client's submission.
  const claimData = effectiveClaimData(claim.summary_json as ClaimSummaryJson, {
    garageName: garageNameDefault(business),
  });
  if (!claimData) {
    return Response.json(
      { error: "no collected data yet — the client hasn't submitted the form" },
      { status: 409 }
    );
  }

  const pdf = new Uint8Array(await fillForm(template, claimData));
  await persistForm(id, insurer, pdf); // archive into the case file (latest per insurer)
  const body = new Blob([pdf], { type: "application/pdf" });
  return new Response(body, {
    headers: {
      "content-disposition": `inline; filename="${insurer}-accident-notice.pdf"`,
    },
  });
}
