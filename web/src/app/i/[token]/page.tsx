import type { Metadata } from "next";
import { createServiceClient } from "@/lib/supabase/service";
import { loadIntakeAgent } from "@/lib/intake/load";
import IntakeCapture from "./IntakeCapture";

// The token is the credential: keep it out of search engines and Referer headers.
// appleWebApp names the icon when the body man adds the page to his home screen.
export const metadata: Metadata = {
  title: "צילום רכב",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  appleWebApp: { capable: true, title: "צילום רכב" },
};

function Invalid() {
  return (
    <div className="mx-auto max-w-md p-10 text-center">
      <div className="text-5xl">❌</div>
      <h1 className="mt-4 text-xl font-bold text-zinc-900">קישור לא תקף</h1>
      <p className="mt-2 text-zinc-500">הקישור הוחלף או בוטל. בקשו מהמשרד את הקישור החדש.</p>
    </div>
  );
}

// The workshop's capture link (no login): plate → photos → done. It can add photos
// and nothing else — no claim, client or document is ever shown here.
// Spec: docs/garage-photo-intake.md (Part B).
export default async function IntakePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return <Invalid />;
  const agent = await loadIntakeAgent(createServiceClient(), token);
  if (!agent) return <Invalid />;
  return <IntakeCapture token={token} businessName={agent.name} />;
}
