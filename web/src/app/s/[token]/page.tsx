import type { Metadata } from "next";
import { createServiceClient } from "@/lib/supabase/service";
import { activeDocuments } from "@/lib/claims/active-documents";
import { effectiveClaimData, type ClaimSummaryJson } from "@/lib/formfill/effective";
import { loadActiveShare } from "@/lib/shares/load";
import { SHARED_DOC_TYPES, sharedVehicle } from "@/lib/shares/share";
import { formatPlate } from "@/lib/intake/intake";
import ShareGallery, { type SharedPhoto } from "./ShareGallery";
import ReportUpload from "./ReportUpload";

const BUCKET = "claim-docs";
const SIGNED_TTL = 60 * 60; // 1h — reloading the page mints fresh URLs

// The token is the credential: keep the page out of search engines and out of the
// Referer header of anything it links to.
export const metadata: Metadata = {
  title: "תמונות רכב לשמאי",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function Invalid() {
  return (
    <div className="mx-auto max-w-md p-10 text-center">
      <div className="text-5xl">❌</div>
      <h1 className="mt-4 text-xl font-bold text-zinc-900">קישור לא תקף</h1>
      <p className="mt-2 text-zinc-500">הקישור שגוי, בוטל או פג תוקפו. בקשו קישור חדש ממי ששלח אותו.</p>
    </div>
  );
}

// The appraiser's view of a claim (no login — gated by the share token): the car
// photos and the vehicle, nothing about the people. Spec: docs/garage-photo-intake.md.
export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return <Invalid />;

  const svc = createServiceClient();
  const share = await loadActiveShare(svc, token, new Date());
  if (!share) return <Invalid />;

  // A link made on the capture screen (doc_ids, migration 023) shows the photos shot
  // then and nothing else of the claim — not its other photos, not the vehicle
  // details the client gave. Otherwise it would read a claim by plate.
  const scoped = share.doc_ids !== null;
  let docsQuery = activeDocuments(svc
    .from("claim_documents")
    .select("id, storage_path, mime, uploaded_at"))
    .eq("claim_id", share.claim_id)
    .in("type", [...SHARED_DOC_TYPES]);
  if (share.doc_ids) docsQuery = docsQuery.in("id", share.doc_ids);
  const [{ data: claim }, { data: rows }] = await Promise.all([
    // A scoped link reads the typed plate (023) instead of the client's summary.
    svc.from("claims").select(scoped ? "id, status, plate, agents(name)" : "id, status, summary_json, agents(name)").eq("id", share.claim_id).single(),
    docsQuery.order("uploaded_at", { ascending: true }),
  ]);
  if (!claim) return <Invalid />;

  // An embedded to-one comes back as an object, an undetected relationship as an array.
  const agentRel = (claim as { agents?: { name?: string | null } | { name?: string | null }[] }).agents;
  const rawName = Array.isArray(agentRel) ? agentRel[0]?.name : agentRel?.name;
  const senderName = rawName?.trim() ? rawName.trim() : null;

  const vehicle = scoped
    ? { plate: typeof (claim as { plate?: unknown }).plate === "string" ? formatPlate((claim as { plate: string }).plate) || null : null, manufacturer: null, model: null, year: null }
    : sharedVehicle(effectiveClaimData((claim as { summary_json?: unknown }).summary_json as ClaimSummaryJson));
  const vehicleLine = [vehicle.manufacturer, vehicle.model, vehicle.year].filter(Boolean).join(" · ");

  const paths = [...new Set((rows ?? []).map((r) => r.storage_path as string))];
  let urlByPath = new Map<string, string>();
  if (paths.length) {
    const { data: signed } = await svc.storage.from(BUCKET).createSignedUrls(paths, SIGNED_TTL);
    urlByPath = new Map(
      (signed ?? []).flatMap((s) => (s.path && !s.error && s.signedUrl ? [[s.path, s.signedUrl] as [string, string]] : [])),
    );
  }
  const photos: SharedPhoto[] = (rows ?? []).flatMap((r, i) => {
    const url = urlByPath.get(r.storage_path as string);
    if (!url) return [];
    const ext = (r.storage_path as string).split(".").pop() ?? "jpg";
    const name = `${vehicle.plate ?? "car"}-${i + 1}.${ext}`;
    return [{
      id: r.id as string,
      url,
      // Storage serves the object as an attachment when `download` names the file.
      downloadUrl: `${url}&download=${encodeURIComponent(name)}`,
      mime: (r.mime as string | null) ?? null,
      uploadedAt: r.uploaded_at as string,
    }];
  });

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-8">
      <header className="rounded-2xl border border-zinc-200 bg-white p-5">
        <p className="text-sm text-zinc-500">{senderName ? `נשלח מ${senderName}` : "תמונות רכב לשמאי"}</p>
        <h1 className="mt-1 text-2xl font-bold text-zinc-900">
          {vehicle.plate ? <bdi dir="ltr">{vehicle.plate}</bdi> : "רכב"}
        </h1>
        {vehicleLine && <p className="mt-1 text-zinc-700">{vehicleLine}</p>}
      </header>

      <section className="rounded-2xl border border-zinc-200 bg-white p-5">
        <h2 className="mb-4 text-lg font-semibold text-zinc-900">
          תמונות הרכב <span className="text-zinc-400">({photos.length})</span>
        </h2>
        {photos.length ? (
          <ShareGallery photos={photos} />
        ) : (
          <p className="rounded-xl border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500">
            עדיין לא הועלו תמונות. אפשר לרענן את הדף מאוחר יותר — הקישור נשאר אותו קישור.
          </p>
        )}
      </section>

      {claim.status !== "closed" && (
        <section className="rounded-2xl border border-zinc-200 bg-white p-5">
          <h2 className="mb-1 text-lg font-semibold text-zinc-900">העלאת דוח שמאי</h2>
          <p className="mb-4 text-sm text-zinc-500">
            הדוח יישמר בתיק{senderName ? ` אצל ${senderName}` : ""}. PDF או תמונה, עד 20MB.
          </p>
          <ReportUpload token={token} />
        </section>
      )}

      <p className="text-center text-xs text-zinc-400">
        הקישור תקף עד {new Date(share.expires_at).toLocaleDateString("he-IL")}. אין להעבירו הלאה.
      </p>
    </main>
  );
}
