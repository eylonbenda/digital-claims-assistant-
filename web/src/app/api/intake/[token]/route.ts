import { createServiceClient } from "@/lib/supabase/service";
import { serverError } from "@/lib/observability/report";
import { INVALID_LINK, parseIntakePlate } from "@/lib/intake/intake";
import { findOrCreateIntake, loadIntakeAgent } from "@/lib/intake/load";

const WHERE = "/api/intake/[token]";

// POST /api/intake/[token]  { plate }   (no login — gated by the business's capture token)
// Joins the car to an open claim with that plate, or opens a pending one. The
// answer is {ok:true} either way, so the link never learns whether a claim existed.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }

  const svc = createServiceClient();
  const agent = await loadIntakeAgent(svc, token);
  if (!agent) return Response.json({ error: INVALID_LINK }, { status: 404 });

  const body = await request.json().catch(() => null);
  const plate = parseIntakePlate((body as { plate?: unknown } | null)?.plate);
  if (!plate) return Response.json({ error: "מספר רישוי לא תקין — 5 עד 8 ספרות" }, { status: 400 });

  try {
    const result = await findOrCreateIntake(svc, agent.id, plate, new Date());
    if (!result.ok) {
      return Response.json({ error: "נקלטו היום הרבה רכבים דרך הקישור. פנו למשרד." }, { status: 429 });
    }
  } catch (err) {
    return serverError(WHERE, err, { step: "find or create" });
  }
  return Response.json({ ok: true });
}
