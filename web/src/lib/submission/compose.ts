import type { ComputedItem } from "@/lib/claims/checklist";
import type { ClaimType } from "@/lib/tasks/types";
import { INSURER_DIRECTORY, claimsAddress } from "./directory";
import { matchInsurer } from "./match";
import { buildSubject } from "./subject";
import { bodyParts, joinBody, type BodyParts } from "./body";
import { docLabel } from "@/lib/claims/doc-labels";

// The slice of a claim the submission builders need. Built by the cockpit page
// from data it already loads — no extra queries.
export type SubmissionClaim = {
  id: string;
  claimType: ClaimType;
  clientName: string | null;
  ourPlate: string | null;
  tpPlate: string | null;
  eventDate: string | null; // ISO date
  atFaultInsurer: string | null; // canonical key OR client free text
  policyInsurer: string | null; // canonical key
  agencyName: string | null;
};

export type Submission = {
  insurerKey: string | null;
  recipient: string | null; // directory address for this track, else null (manual entry)
  cc: string[];
  verified: boolean;
  subject: string;
  body: string;
  // The body around its attachment list — the panel rebuilds the text from it.
  bodyParts: BodyParts;
  attachments: { label: string; storagePath: string }[];
  // own_policy only: the insurer the attached accident-notice form was filled for, so
  // the panel can flag a form for another insurer (after "שליחה למבטחת אחרת"). The
  // third-party tracks attach the client's own insurer's form by design — never flagged.
  formInsurer: string | null;
};

/** The clerk's changes to the packet: default files left out, other claim files added. */
export type AttachmentSelection = {
  exclude: string[]; // storage paths of default attachments
  extras: { label: string; storagePath: string }[];
};

/**
 * The claim's files that are NOT in the default packet — off this track's checklist,
 * or filed as "other". The clerk can add them to the send. Labeled once here, for
 * the panel and the send route alike, so both name a file the same way.
 */
export function otherDocuments(
  docs: { id: string; type: string; storage_path: string }[],
  defaultPaths: Set<string>,
): { id: string; label: string; storagePath: string }[] {
  const seenPath = new Set<string>();
  const rest = docs.filter((d) => {
    if (defaultPaths.has(d.storage_path) || seenPath.has(d.storage_path)) return false;
    seenPath.add(d.storage_path);
    return true;
  });
  const perType = new Map<string, number>();
  rest.forEach((d) => perType.set(d.type, (perType.get(d.type) ?? 0) + 1));
  const seen = new Map<string, number>();
  return rest.map((d) => {
    const n = perType.get(d.type)!;
    const i = (seen.get(d.type) ?? 0) + 1;
    seen.set(d.type, i);
    return {
      id: d.id,
      label: n > 1 ? `${docLabel(d.type)} (${i}/${n})` : docLabel(d.type),
      storagePath: d.storage_path,
    };
  });
}

export function composeSubmission(input: {
  claim: SubmissionClaim;
  checklist: ComputedItem[];
  docs: { type: string; storage_path: string }[];
  forms: { insurer: string | null; storage_path: string }[];
  // Generated demand forms (טופס דרישה), newest first.
  demandForms: { storage_path: string }[];
  // Absent: the default packet. The body lists whatever is finally attached.
  selection?: AttachmentSelection;
}): Submission | null {
  const { claim, checklist, docs, forms, demandForms, selection } = input;
  if (claim.claimType === "unknown") return null;

  // matchInsurer accepts both canonical keys and Hebrew labels, so this covers
  // claims.at_fault_insurer whether it holds our key or the client's free text.
  const insurerKey =
    claim.claimType === "own_policy"
      ? claim.policyInsurer
      : matchInsurer(claim.atFaultInsurer);
  const entry = insurerKey ? INSURER_DIRECTORY[insurerKey] : undefined;
  // Own-policy claims go to the insurer's policy desk; both third-party tracks go to
  // the at-fault insurer's third-party desk.
  const recipient = entry ? claimsAddress(entry, claim.claimType === "own_policy" ? "own_policy" : "third_party") : null;

  // Attachments: the latest generated accident-notice form, then every uploaded
  // doc on this track's checklist, labeled in Hebrew.
  const attachments: { label: string; storagePath: string }[] = [];
  const form = forms[0];
  if (form) attachments.push({ label: "טופס הודעה על תאונה", storagePath: form.storage_path });
  // Every file of each type is listed — the פקידה attaches from this
  // list, so collapsing multi-file types (damage photos, both licence sides)
  // would send an incomplete packet that looks complete.
  const byType = new Map<string, string[]>();
  for (const d of docs) {
    const list = byType.get(d.type) ?? [];
    list.push(d.storage_path);
    byType.set(d.type, list);
  }
  for (const item of checklist) {
    // Optional docs count too: if it's on file, someone meant the insurer to see it.
    if (item.kind !== "doc" || !item.docType || !item.done) continue;
    const paths = byType.get(item.docType) ?? [];
    paths.forEach((path, i) => {
      const label = paths.length > 1 ? `${item.label} (${i + 1}/${paths.length})` : item.label;
      // One file filed under two types (a report that holds the fee invoice) is
      // attached once, under both labels.
      const same = attachments.find((a) => a.storagePath === path);
      if (same) same.label = `${same.label} + ${label}`;
      else attachments.push({ label, storagePath: path });
    });
  }
  // The generated demand form belongs to the third_party_report track only — the
  // classification is revisable, so a form generated before a track change must not
  // ride along on another track's submission. An uploaded demand form (e.g. from
  // Libra) wins; otherwise attach the newest generated one.
  const hasUploadedDemand = docs.some((d) => d.type === "demand_form");
  const demand = demandForms[0];
  if (claim.claimType === "third_party_report" && !hasUploadedDemand && demand) attachments.push({ label: "טופס דרישה", storagePath: demand.storage_path });

  const dropped = new Set(selection?.exclude ?? []);
  const final = attachments.filter((a) => !dropped.has(a.storagePath));
  for (const extra of selection?.extras ?? []) {
    if (!final.some((a) => a.storagePath === extra.storagePath)) final.push(extra);
  }

  const parts = bodyParts(claim);
  return {
    insurerKey: insurerKey ?? null,
    recipient,
    cc: recipient && entry ? entry.cc : [],
    verified: recipient !== null,
    subject: buildSubject(claim),
    body: joinBody(parts, final.map((a) => a.label)),
    bodyParts: parts,
    attachments: final,
    formInsurer:
      claim.claimType === "own_policy" && form && final.some((a) => a.storagePath === form.storage_path)
        ? (form.insurer ?? null)
        : null,
  };
}
