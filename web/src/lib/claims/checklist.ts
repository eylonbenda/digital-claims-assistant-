export type ItemKind = "doc" | "form" | "milestone";
export type ItemSection = "base" | "late" | "conditional" | "milestone";

export type ChecklistItemDef = {
  key: string;
  label: string;
  kind: ItemKind;
  docType?: string;
  mandatory: boolean;
  blocking: boolean;
  section: ItemSection;
  note?: string;
  // Circumstance that makes this item actually required. While the flag is off the
  // item stays listed (the agent may still know it applies and upload it) but never
  // counts as blocking — a plain own-policy collision must not be held up by a
  // police report or a lien release that the case never called for.
  requiresFlag?: keyof ClaimFlags;
  // Whether the CLIENT can supply this doc themselves (photograph/upload over
  // WhatsApp). Absent = true. Set to false for docs the agent/appraiser produces
  // (e.g. demand_form, a demand letter drafted by the agent) — chase messages must
  // never ask the client for something only the agent's side can produce.
  clientSuppliable?: boolean;
  // ISO timestamp. The item exists only on claims opened at or after it — and not
  // at all when the caller does not know when the claim was opened. For an item
  // added to a track after claims on that track are already in flight.
  appliesFrom?: string;
};

export type ClaimFlags = {
  theft: boolean;
  lien: boolean;
  business_use: boolean;
  policy_activated: boolean;
  garage_network_rider: boolean;
  // The licence has no second side to photograph (a temporary paper licence), or the
  // client can only supply one. One image then satisfies the licence, and a signed
  // consent form (info_consent) is required in place of the missing side — the insurer
  // pulls the licence data from משרד הרישוי instead (pilot, 2026-11-30).
  // Not a claims column: derived by licenceOneSide(), so it ships without a migration.
  licence_one_side: boolean;
  // Third-party claim settled on the appraiser's estimate, car not repaired
  // ("דו"ח גלובלי"). Only meaningful on third_party_report.
  no_repair: boolean;
};

// Repair artefacts a no-repair third_party_report never produces — no invoice, no
// receipt, the car never enters a garage. Dropped (not just unblocked) so the chase
// never asks for them; flipping the flag back restores them with their uploads intact.
export const NO_REPAIR_DROPPED_KEYS = ["garage_invoice", "repair_receipt", "car_at_garage"] as const;

// Key under claims.checklist_state where the agent's own answer is stored.
export const LICENCE_ONE_SIDE_KEY = "licence_one_side";

// Whether the claim runs on a one-sided licence. The agent's explicit answer
// (checklist_state) wins in either direction; otherwise what the claimant ticked in
// the wizard (summary_json.collected.licenceOneSide).
export function licenceOneSide(summaryJson: unknown, checklistState: unknown): boolean {
  const agent = (checklistState as Record<string, unknown> | null | undefined)?.[LICENCE_ONE_SIDE_KEY];
  if (typeof agent === "boolean") return agent;
  const collected = (summaryJson as { collected?: { licenceOneSide?: unknown } } | null | undefined)?.collected;
  return collected?.licenceOneSide === true;
}

// The circumstance flags of a claims row, for computeChecklist. The one place that
// knows which flags are columns and which are derived.
export function claimFlags(c: {
  theft?: unknown;
  lien?: unknown;
  business_use?: unknown;
  policy_activated?: unknown;
  garage_network_rider?: unknown;
  no_repair?: unknown;
  summary_json?: unknown;
  checklist_state?: unknown;
}): ClaimFlags {
  return {
    theft: !!c.theft,
    lien: !!c.lien,
    business_use: !!c.business_use,
    policy_activated: !!c.policy_activated,
    garage_network_rider: !!c.garage_network_rider,
    licence_one_side: licenceOneSide(c.summary_json, c.checklist_state),
    no_repair: !!c.no_repair,
  };
}

export type ComputedItem = ChecklistItemDef & { done: boolean };

export const SECTION_LABELS: Record<ItemSection, string> = {
  base: "מסמכי בסיס",
  late: "מסמכים לאחר תיקון / הגשה",
  conditional: "מסמכים מותנים",
  milestone: "אבני דרך",
};

// ─── per-track item configs ──────────────────────────────────────────────────

// The licence item is satisfied by two uploads of one doc type (DOC_MIN_COUNT).
const LICENCE_SIDES_NOTE = "שני הצדדים";
export const LICENCE_ONE_SIDE_NOTE = "צד אחד — רישיון זמני / ללא צד אחורי";

// The consent form that stands in for the missing licence side. Added to any track
// whose checklist lists the licence, once licence_one_side is on.
const LICENCE_CONSENT: ChecklistItemDef = {
  key: "info_consent",
  label: "טופס הסכמה למשרד הרישוי",
  kind: "doc",
  docType: "info_consent",
  mandatory: true,
  blocking: true,
  section: "base",
  note: "חתום ע\"י הנהג — במקום הצד החסר ברישיון",
};

// The third-party tracks list the driving licence only on claims opened from this
// date. A mandatory base document keeps chase_missing_docs open (chaseItems), so
// adding it to every open third-party claim at once would reopen that task and
// propose a reminder on each one that lacks the licence — the same flood
// BOTH_SIDES_LICENCE_FROM avoids. Older claims keep the checklist they had.
export const TP_LICENCE_FROM = "2026-11-15T00:00:00Z";

const OWN_POLICY: ChecklistItemDef[] = [
  { key: "accident_form",        label: "טופס הודעה על תאונה",              kind: "form",      mandatory: true,  blocking: true,  section: "base" },
  { key: "drivers_license",      label: "רישיון נהיגה",                    kind: "doc",  docType: "drivers_license",      mandatory: true,  blocking: true,  section: "base", note: LICENCE_SIDES_NOTE },
  { key: "vehicle_reg",          label: "רישיון רכב",                      kind: "doc",  docType: "vehicle_reg",          mandatory: true,  blocking: true,  section: "base" },
  { key: "car_photo",            label: "תמונות נזק",                      kind: "doc",  docType: "car_photo",            mandatory: true,  blocking: false, section: "base" },
  { key: "appraiser_report",     label: "דוח שמאי",                        kind: "doc",  docType: "appraiser_report",     mandatory: true,  blocking: false, section: "late", clientSuppliable: false },
  { key: "garage_invoice",       label: "חשבונית תיקון",                   kind: "doc",  docType: "garage_invoice",       mandatory: true,  blocking: false, section: "late", clientSuppliable: false },
  { key: "bank_details",         label: "פרטי חשבון בנק",                  kind: "doc",  docType: "bank_details",         mandatory: true,  blocking: false, section: "late" },
  { key: "police_report",        label: "אישור משטרה",                     kind: "doc",  docType: "police_report",        mandatory: false, blocking: true,  section: "conditional", note: "גניבה / ונדליזם", requiresFlag: "theft" },
  { key: "keys",                 label: "מפתחות הרכב",                     kind: "doc",  docType: "keys",                 mandatory: false, blocking: true,  section: "conditional", note: "גניבה בלבד", requiresFlag: "theft" },
  { key: "lien_release",         label: "אישור הסרת שיעבוד",               kind: "doc",  docType: "lien_release",         mandatory: false, blocking: true,  section: "conditional", note: "רכב משועבד", requiresFlag: "lien" },
  { key: "vat_offset_confirmation", label: 'אישור רו"ח — קיזוז מע"מ',    kind: "doc",  docType: "vat_offset_confirmation", mandatory: false, blocking: false, section: "conditional", note: "לקוח עסקי", requiresFlag: "business_use" },
  { key: "car_at_garage",        label: "רכב נכנס למוסך",                  kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
  { key: "submitted_to_insurer", label: "הוגש למבטח",                      kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
  { key: "payment_received",     label: "התקבל תשלום",                      kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
];

const THIRD_PARTY_REPORT: ChecklistItemDef[] = [
  { key: "accident_form",            label: "טופס הודעה על תאונה",                       kind: "form",      mandatory: true,  blocking: true,  section: "base" },
  // Collected by the wizard on every track; listed here so the agent sees it, the
  // chase asks for it and the submission packet carries it. Not gating submission
  // (same standing as עבר ביטוחי). New claims only — see TP_LICENCE_FROM.
  { key: "drivers_license",          label: "רישיון נהיגה",                            kind: "doc",  docType: "drivers_license",          mandatory: true,  blocking: false, section: "base", note: LICENCE_SIDES_NOTE, appliesFrom: TP_LICENCE_FROM },
  { key: "vehicle_reg",              label: "רישיון רכב",                               kind: "doc",  docType: "vehicle_reg",              mandatory: true,  blocking: true,  section: "base" },
  { key: "car_photo",                label: "תמונות נזק",                               kind: "doc",  docType: "car_photo",                mandatory: true,  blocking: true,  section: "base" },
  { key: "demand_form",              label: "מכתב דרישה",                               kind: "doc",  docType: "demand_form",              mandatory: true,  blocking: true,  section: "base", clientSuppliable: false },
  // Requested when the claim opens. Mutually exclusive with loss_confirmation —
  // filtered by policy_activated in computeChecklist.
  { key: "no_claim_confirmation",    label: "אישור אי-הגשת תביעה",                      kind: "doc",  docType: "no_claim_confirmation",    mandatory: true,  blocking: true,  section: "base", note: "כשלא הופעלה פוליסת הלקוח" },
  // Required but not gating submission until the pilot confirms insurers won't
  // handle a claim without it — it may be slow to obtain.
  { key: "insurance_history",        label: "עבר ביטוחי",                               kind: "doc",  docType: "insurance_history",        mandatory: true,  blocking: false, section: "base" },
  { key: "appraiser_report",         label: "דוח שמאי (כולל תמונות צבעוניות)",          kind: "doc",  docType: "appraiser_report",         mandatory: true,  blocking: true,  section: "late", clientSuppliable: false },
  { key: "assessor_fee_invoice",     label: 'חשבון שכ"ט שמאי',                         kind: "doc",  docType: "assessor_fee_invoice",     mandatory: true,  blocking: false, section: "late", clientSuppliable: false },
  { key: "assessor_fee_receipt",     label: 'קבלה על שכ"ט שמאי',                       kind: "doc",  docType: "assessor_fee_receipt",     mandatory: true,  blocking: false, section: "late", clientSuppliable: false },
  { key: "garage_invoice",           label: "חשבונית תיקון מקורית",                     kind: "doc",  docType: "garage_invoice",           mandatory: true,  blocking: true,  section: "late", clientSuppliable: false },
  // Still required for the file, but deliberately not gating readiness for now —
  // the receipt lands well after the invoice and was stalling otherwise-ready claims.
  { key: "repair_receipt",           label: "קבלה על תשלום (≠ חשבונית)",               kind: "doc",  docType: "repair_receipt",           mandatory: true,  blocking: false, section: "late", note: "נדרשת בנפרד מהחשבונית", clientSuppliable: false },
  { key: "bank_details",             label: "פרטי חשבון בנק",                           kind: "doc",  docType: "bank_details",             mandatory: false, blocking: false, section: "late", note: "אופציונלי" },
  { key: "loss_confirmation",      label: "אישור הפסדים",                             kind: "doc",  docType: "loss_confirmation",        mandatory: false, blocking: true,  section: "late", note: "כשהופעלה פוליסת הלקוח" },
  // Optional / conditional
  { key: "info_consent",             label: "הסכמה למשרד הרישוי",                       kind: "doc",  docType: "info_consent",             mandatory: false, blocking: false, section: "conditional", note: "לבדיקת עבר הרכב" },
  { key: "power_of_attorney",        label: "ייפוי כוח (§68)",                          kind: "doc",  docType: "power_of_attorney",        mandatory: false, blocking: false, section: "conditional", note: 'כשמגיש עו"ד / מוסך / סוכן' },
  { key: "car_at_garage",            label: "רכב נכנס למוסך",                           kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
  { key: "submitted_to_tp_insurer",  label: "הוגש לצד ג'",                             kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
  { key: "payment_received",         label: "התקבל תשלום",                               kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
];

const THIRD_PARTY_SETTLEMENT: ChecklistItemDef[] = [
  { key: "accident_form",         label: "טופס הודעה על תאונה",         kind: "form",      mandatory: true,  blocking: true,  section: "base" },
  // Collected by the wizard on every track; listed here so the agent sees it, the
  // chase asks for it and the submission packet carries it. Not gating submission
  // (same standing as עבר ביטוחי). New claims only — see TP_LICENCE_FROM.
  { key: "drivers_license",       label: "רישיון נהיגה",                            kind: "doc",  docType: "drivers_license",       mandatory: true,  blocking: false, section: "base", note: LICENCE_SIDES_NOTE, appliesFrom: TP_LICENCE_FROM },
  { key: "vehicle_reg",           label: "רישיון רכב",                  kind: "doc",  docType: "vehicle_reg",           mandatory: true,  blocking: true,  section: "base" },
  { key: "car_photo",             label: "תמונות נזק",                  kind: "doc",  docType: "car_photo",             mandatory: true,  blocking: true,  section: "base" },
  { key: "no_claim_confirmation", label: "אישור אי-הגשת תביעה",        kind: "doc",  docType: "no_claim_confirmation", mandatory: true,  blocking: true,  section: "base" },
  { key: "bank_details",          label: "פרטי חשבון בנק",              kind: "doc",  docType: "bank_details",          mandatory: false, blocking: false, section: "conditional", note: "ירידת ערך / פיצוי ישיר" },
  { key: "approval_requested",    label: "נשלחה בקשת אישור מסלול",    kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
  { key: "route_approved",        label: "אושר מסלול מוסך הסדר",      kind: "milestone", mandatory: true,  blocking: true,  section: "milestone" },
  { key: "car_at_garage",         label: "רכב נכנס למוסך הסדר",        kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
  { key: "payment_received",      label: "שולם / הושלם",                kind: "milestone", mandatory: true,  blocking: false, section: "milestone" },
];

const UNKNOWN: ChecklistItemDef[] = [
  { key: "accident_form",    label: "טופס הודעה על תאונה", kind: "form",      mandatory: true, blocking: false, section: "base" },
  { key: "drivers_license",  label: "רישיון נהיגה",        kind: "doc",  docType: "drivers_license", mandatory: true, blocking: false, section: "base" },
  { key: "vehicle_reg",      label: "רישיון רכב",          kind: "doc",  docType: "vehicle_reg",     mandatory: true, blocking: false, section: "base" },
  { key: "car_photo",        label: "תמונות נזק",          kind: "doc",  docType: "car_photo",       mandatory: true, blocking: false, section: "base" },
];

const TRACK_ITEMS: Record<string, ChecklistItemDef[]> = {
  own_policy: OWN_POLICY,
  third_party_report: THIRD_PARTY_REPORT,
  third_party_settlement: THIRD_PARTY_SETTLEMENT,
  unknown: UNKNOWN,
};

// Every item of every track, for derivations that must cover all tracks.
export const ALL_TRACK_ITEMS: readonly ChecklistItemDef[] = Object.values(TRACK_ITEMS).flat();

// ─── public API ──────────────────────────────────────────────────────────────

// Completed uploads needed before a document counts as supplied on the agent side.
// The driving licence needs both sides (pilot, 2026-09-29) — kept on one doc type
// because `doc_type` is a Postgres enum and splitting it would mean a hand-applied
// migration plus changes across form-fill and chase.
export const DOC_MIN_COUNT: Record<string, number> = { drivers_license: 2 };

// Applied only to claims opened from this date. The ~50 pilot claims already holding
// a single licence image would otherwise all flip back to incomplete at once and
// reopen their chase tasks, flooding the agent's list. Those files still need both
// sides — she chases them by hand rather than through a backlog dumped in one go.
// Bump this if the change ships later than planned.
export const BOTH_SIDES_LICENCE_FROM = "2026-09-30T00:00:00Z";

// Which document types are satisfied, honouring the per-type minimum. Replaces
// `new Set(docs.map(d => d.type))` at every call site: mere presence of one row was
// the old definition of "supplied", and it would tick the licence on a single side —
// closing `chase_missing_docs` while the back is still missing.
export function satisfiedDocTypes(
  rows: { type: string }[],
  claimCreatedAt?: string | null,
  // ClaimFlags.licence_one_side — a single licence image is then all there is.
  oneSidedLicence = false,
): Set<string> {
  const opened = claimCreatedAt ? new Date(claimCreatedAt).getTime() : NaN;
  const legacy = Number.isNaN(opened) || opened < Date.parse(BOTH_SIDES_LICENCE_FROM);

  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);

  const out = new Set<string>();
  for (const [type, n] of counts) {
    const min = oneSidedLicence && type === "drivers_license" ? 1 : (DOC_MIN_COUNT[type] ?? 1);
    if (n >= (legacy ? 1 : min)) out.add(type);
  }
  return out;
}

// A document the claimant explicitly deferred in the wizard ("אין לי את זה כרגע —
// אשלח בהמשך"). The item stays undone and still blocks, but the agent sees why it
// is missing instead of guessing whether the client skipped, failed or never looked.
export const DEFERRED_NOTE = "הלקוח סימן שישלח בהמשך";

export function computeChecklist(
  claimType: string,
  uploadedDocTypes: Set<string>,
  hasGeneratedForm: boolean,
  checklistState: Record<string, boolean>,
  flags: ClaimFlags,
  deferredDocTypes: Set<string> = new Set(),
  // claims.created_at — decides which date-gated items (appliesFrom) exist.
  claimCreatedAt?: string | null,
): ComputedItem[] {
  const opened = claimCreatedAt ? Date.parse(claimCreatedAt) : NaN;
  let items = (TRACK_ITEMS[claimType] ?? TRACK_ITEMS.unknown).filter(
    (i) => !i.appliesFrom || opened >= Date.parse(i.appliesFrom),
  );

  if (claimType === "third_party_report") {
    if (flags.policy_activated) {
      // loss_confirmation replaces no_claim_confirmation as the blocking doc
      items = items
        .filter((i) => i.key !== "no_claim_confirmation")
        .map((i) => (i.key === "loss_confirmation" ? { ...i, mandatory: true } : i));
    } else {
      items = items.filter((i) => i.key !== "loss_confirmation");
    }
    if (flags.no_repair) {
      const dropped: readonly string[] = NO_REPAIR_DROPPED_KEYS;
      items = items.filter((i) => !dropped.includes(i.key));
    }
  }

  // A conditional item only blocks once its circumstance flag is on. Flags default
  // to false, so an ordinary claim is never held up by a document its facts never
  // called for; the item still renders so the agent can act on it if they know better.
  items = items.map((i) =>
    i.requiresFlag && !flags[i.requiresFlag] ? { ...i, blocking: false } : i,
  );

  // One-sided licence: the consent form joins the base documents right after the
  // licence, with the licence's own standing on this track (it gates submission only
  // where the licence does). A track that doesn't list the licence gets nothing.
  if (flags.licence_one_side) {
    const licence = items.find((i) => i.key === "drivers_license");
    if (licence) {
      items = items
        .filter((i) => i.key !== LICENCE_CONSENT.key)
        .flatMap((i) =>
          i.key === "drivers_license"
            ? [{ ...i, note: LICENCE_ONE_SIDE_NOTE }, { ...LICENCE_CONSENT, blocking: licence.blocking }]
            : [i],
        );
    }
  }

  return items.map((item) => {
    const done =
      item.kind === "form"
        ? hasGeneratedForm
        : item.kind === "doc"
          ? !!(item.docType && uploadedDocTypes.has(item.docType))
          : !!checklistState[item.key];
    // Only annotate while it is still missing — once the file lands the note is
    // stale, and an item's own note (a conditional's circumstance) always wins.
    const deferred =
      !done && item.kind === "doc" && !!item.docType && deferredDocTypes.has(item.docType);
    return {
      ...item,
      done,
      ...(deferred && !item.note ? { note: DEFERRED_NOTE } : {}),
    };
  });
}

// Client-facing chase messages (WhatsApp) must only ask for docs the client can
// actually supply — a system-generated form (kind='form'), an agent-owned
// milestone (kind='milestone'), or a doc the agent drafts and sends itself
// (clientSuppliable: false, e.g. demand_form — a demand letter) can never be
// satisfied by the client uploading something over WhatsApp. The
// repair-side docs (appraiser report, assessor fee invoice/receipt, repair
// invoice/receipt) are agent-sourced too: the claim handler gets them from the
// garage / appraiser working on the car, not from the client (decided
// 2026-11-11). They stay on the checklist — and appraiser_report/garage_invoice
// still gate submission — the agent uploads them from the cockpit. Shared by web/src/lib/outbound/load.ts and
// CockpitHeader.tsx so both chase surfaces stay in sync.
export function chaseableLabels(
  items: { kind: ItemKind; label: string; clientSuppliable?: boolean }[],
): string[] {
  return items.filter(isClientDoc).map((i) => i.label);
}

// What the outbound chase asks the client for. Wider than the blocking list: a
// required start-of-claim doc that doesn't gate submission (עבר ביטוחי) keeps
// chase_missing_docs open, so the message has to name it.
export function chaseItemLabels(items: ComputedItem[]): string[] {
  return chaseItems(items).map((i) => i.label);
}

function isClientDoc(i: { kind: ItemKind; clientSuppliable?: boolean }): boolean {
  return i.kind === "doc" && i.clientSuppliable !== false;
}

// The items behind chaseItemLabels (chase_missing_docs, and the cockpit's ad-hoc
// chase, which asks for a subset of these).
export function chaseItems(items: ComputedItem[]): ComputedItem[] {
  return items.filter(
    (i) => isClientDoc(i) && !i.done && (i.blocking || (i.section === "base" && i.mandatory)),
  );
}

// The items behind missing_doc_labels (collect_private_report_docs): required
// post-repair docs the checklist doesn't gate readiness on (repair_receipt, the
// assessor fee docs), so they still get asked for.
export function missingLateDocItems(items: ComputedItem[]): ComputedItem[] {
  return items.filter((i) => isClientDoc(i) && i.mandatory && !i.done && i.section === "late");
}

// Every not-done item any chase message may ask the client for, deduplicated, in
// checklist order. The client follow-up link renders an upload field per item, so
// whatever a message names, the link can accept.
export function clientRequestedItems(items: ComputedItem[]): ComputedItem[] {
  const keys = new Set([...chaseItems(items), ...missingLateDocItems(items)].map((i) => i.key));
  return items.filter((i) => keys.has(i.key));
}

// Doc types a client may upload through the public token routes: every doc any
// track lists as client-suppliable, plus the free-form third-party bucket the
// wizard collects. A type marked clientSuppliable: false on ANY track is never in
// here — the token route is unauthenticated beyond the link, and an agent-side
// document (the demand letter) must not be writable from it.
export const CLIENT_UPLOAD_DOC_TYPES: ReadonlySet<string> = (() => {
  const all = ALL_TRACK_ITEMS;
  const agentOnly = new Set(
    all.filter((i) => i.kind === "doc" && i.clientSuppliable === false).map((i) => i.docType),
  );
  const types = new Set<string>(["third_party_doc"]);
  for (const i of all) {
    if (isClientDoc(i) && i.docType && !agentOnly.has(i.docType)) types.add(i.docType);
  }
  return types;
})();

export function groupBySection(
  items: ComputedItem[],
): { section: ItemSection; label: string; items: ComputedItem[] }[] {
  const ORDER: ItemSection[] = ["base", "late", "conditional", "milestone"];
  const map = new Map<ItemSection, ComputedItem[]>();
  for (const item of items) {
    if (!map.has(item.section)) map.set(item.section, []);
    map.get(item.section)!.push(item);
  }
  return ORDER.filter((s) => map.has(s)).map((s) => ({
    section: s,
    label: SECTION_LABELS[s],
    items: map.get(s)!,
  }));
}

// The overview's readiness count: how many of the items that gate sending the
// claim are in place. Optional documents and milestones are left out — counting
// them kept a claim that was ready to send looking partial until it was paid.
// A track that gates on nothing (unknown) falls back to its mandatory documents,
// so the count never reads 0/0.
export function readinessCount(items: ComputedItem[]): { done: number; total: number } {
  const blocking = items.filter((i) => i.blocking);
  const counted = blocking.length
    ? blocking
    : items.filter((i) => i.mandatory && i.kind !== "milestone");
  return { done: counted.filter((i) => i.done).length, total: counted.length };
}
