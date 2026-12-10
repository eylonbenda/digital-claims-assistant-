# Garage photo intake + appraiser share link — spec

> **Status:** **Part A built** (2026-12-05, migration `020`). **Part B built** (2026-12-10, migration
> `023`) — built ahead of the [validation gate](#validation-gate) at the owner's call. Routes in
> `app-map.md`.
>
> Part A as built differs from the text below in two ways: creating a link revokes the claim's
> previous one (one active link per claim), and uploads are capped at 10 per link instead of
> rate-limited.
>
> Part B as built differs from the text below: no `claim_documents.source` column (a pending
> intake is marked by `claims.intake_pending` + an `intake_received` event); no "אחרי תאונה?"
> question on the capture screen; "שליחה לשמאי" makes a link to **only the photos shot in that
> session** (`claim_shares.doc_ids`), not to the claim, so the anonymous link can't read a claim by plate; one link per business (no
> per-employee links); caps are 40 new claims per 24h and 60 photos per claim. The client wizard
> gets the plate pre-filled but still asks for car photos.
>
> **Origin:** a conversation with an appraiser (שמאי) who was shown the product. His claim: the garages
> he works with photograph every car the moment it arrives and forward the photos to whoever needs
> them — first of all to him. He pointed at **CarTic** (cartic.app) as a company doing exactly this.
> This is second-hand evidence from a non-buyer; treat it as a hypothesis, not a requirement.

## Problem

For a garage, a claim starts when **the car is in the yard**, not when the client messages "עברתי
תאונה". Today the system has no entry point for that moment:

- A claim is opened by the clerk (פקידה) in `NewClaimForm` from a client name + phone; car photos
  arrive later, from the client's wizard (`/c/[token]`), or stay in the body man's WhatsApp.
- Nothing shares a case file outward to an appraiser. The only exports are the insurer submission
  email and free-form `ComposeEmail`.
- The person who photographs (פחח / מנהל עבודה) is not the system's user, and there is **one login
  per business** (`agents.auth_user_id` is unique) — sharing it would put every client's ID and
  licence on a workshop phone.

What already exists and is reused: `doc_type = 'car_photo'` (multi-file), the `claim-docs` bucket,
magic-byte sniffing (`lib/files/sniff.ts`), client-side compression (`lib/images/compress.ts`), the
gallery in `ClaimDocuments.tsx`, and appraiser-report amount extraction (`appraiser-amounts`).

## Competitor reference — CarTic

Mobile app (iOS/Android) for garages and body shops. Flow: plate number → open an "event" (תקלה /
נזק / תיקון) → shoot → send the appraiser or customer a secure link via WhatsApp/email. Headline:
"השמאי לא צריך אפליקציה". Priced per user count (Basic ≤3, Pro ≤5, Enterprise), 14-day trial, no
prices published. Only the homepage was readable; no AI, shot list, or integrations are claimed.

It is a **photo silo**: no claim, no insured, no insurer, no forms. We do not compete on photo
management (cataloguing by damage type, video, all repair jobs). Our angle is that the photos land
inside a claim that already produces the accident notice, the tasks and the demand letter.

## Scope — two parts, independently shippable

| | Part A — appraiser share link | Part B — garage intake link |
|---|---|---|
| What | Read-only tokenized page of a claim's car photos; appraiser can upload his report back | Per-business capture link: plate → photos → a pending claim |
| Depends on | Nothing new upstream — works for photos from client or clerk | A person in the workshop changing a habit |
| Build first | **Yes** | Only if the validation gate passes |

### Out of scope (both parts)

Native app · per-employee users/roles · guided shot list · video · damage-type cataloguing · AI
damage detection · non-claim repair jobs · plate → vehicle-registry lookup.

---

## Part A — appraiser share link

**Flow.** In the claim view the clerk taps "שתף עם שמאי" → gets a link → sends it by WhatsApp/email.
The appraiser opens `/s/[token]` with no account and sees the car photos (lightbox + download) and
vehicle details. He can upload his report on the same page; it is filed as `appraiser_report` and
flows into the existing amount-extraction suggestion.

**Exposure rule (חוק הגנת הפרטיות).** The page shows `car_photo` documents, plate, manufacturer,
year, and the garage's name — **nothing else**. No ID card, driver's licence, client phone, or
policy data. The allow-list is by `doc_type`, enforced server-side.

**Design.**
- New table `claim_shares` (`id`, `claim_id`, `token`, `created_at`, `expires_at`, `revoked_at`) —
  not a column on `claims`, so a link can be revoked and re-issued without touching `access_token`.
  Default expiry **[proposal]** 30 days.
- `GET /s/[token]` — server component, service role, short-lived signed URLs (same as the dashboard).
- `POST /api/shares/[token]/report` — single PDF/image, sniffed, 20MB cap, inserted as
  `appraiser_report`, fires `doc_uploaded`.
- Dashboard: create / copy / revoke in the claim view.

---

## Part B — garage intake link

### Who opens the claim

The body man creates an **intake** (plate + photos). The clerk turns it into a real claim. The body
man never sees a claim, a client, or a document — to him this is a camera with one field.

### Flow

**One-time setup.** Owner or clerk copies "קישור צילום למוסך" from dashboard settings and sends it to
the workshop phone; the body man adds it to his home screen. No username, no password.

**Per car (≈30 seconds, next to the car).**
1. Tap the icon → `/i/[token]`.
2. Type the plate number (validated with `lib/validation/il.ts`).
3. Tap "צלם" — camera or gallery, several photos in a row, compressed and uploaded in the background.
4. Tap "סיום" → "התקבל ✓". Optional "שלח גם לשמאי" opens WhatsApp with a Part A link, so the new
   path *replaces* the action he already does rather than adding one.

**System.**
- An open claim of this business with the same plate exists → photos are attached to it. The
  response is identical either way: the anonymous link must never reveal that a claim exists.
- Otherwise → a new claim, `claim_type = 'unknown'`, plate + photos, no client name or phone, marked
  as a pending intake.

**Clerk (dashboard).** A row "רכב חדש התקבל — 12-345-67 · 8 תמונות · לפני 10 דקות". She picks one:
- **תביעה** — adds client name + phone; from here it is an ordinary claim. The client's wizard skips
  car photos and has the plate pre-filled.
- **לא תביעה** — deletes it (routine service photographed by mistake).
- **שייך לתיק אחר** — manual merge, for a mistyped plate.

**Owner.** Sets up the link once; in a small garage where he receives the cars himself he simply
plays the body man's role.

### Access model

| Option | Verdict |
|---|---|
| **Per-business capture token** in the URL | **Chosen.** Same pattern as `claims.access_token`, one level up. Can only create an intake and upload to it; reads nothing. Revocable + re-issuable. |
| Share the business login | Rejected — exposes all clients' PII on a workshop phone. |
| Per-employee users | Deferred — needs a users table, RLS and roles. If "who shot this" turns out to matter, issue one token per employee before building users. |

### Design

- **Migration (one file, applied by hand in the Supabase SQL editor — dev and prod):**
  `agents.intake_token text unique`; `claims.plate text` + index on `(agent_id, plate)` (today the
  plate lives only inside wizard state, `vehicle.plate`, so it cannot be matched); `claims.intake_pending
  boolean not null default false`; `claim_documents.source text` (`client` | `staff` | `intake` |
  `appraiser`) — there is no who-uploaded column today.
- **`/i/[token]`** — mobile-only page, three screens, Hebrew/RTL. No `capture` attribute on the file
  input (it hides the gallery; removed on purpose elsewhere — see `status.md`).
- **`POST /api/intake/[token]`** `{plate}` → find-or-create, returns an opaque upload handle.
  Uploads go through the existing sniff/size checks (8MB cap, as for the client route).
- **Compression:** reuse `lib/images/compress.ts` (1600px, JPEG 0.8) — matters on cellular in a yard.
  HEIC that the browser cannot decode is stored as-is; fine for car photos.
- **Task engine:** `claim_created` spawns `finish_wizard` (nudge the client by WhatsApp), which is
  meaningless with no phone. Intake fires a separate `intake_received` event; `finish_wizard` starts
  when the clerk confirms and adds the client.
- **Dashboard:** pending-intake rows above the claims list; "התקבל מהמוסך" tag; settings card to
  copy / rotate the capture link.
- **Abuse:** rate-limit per token; rotation invalidates the old link immediately.

### Edge cases

- **Client opened a claim before arriving** → plate match attaches the photos, silently.
- **Third-party track** — the typed plate is our client's car, not the at-fault party's. Unrelated to
  `third_parties.plate`.
- **Mistyped plate** → creates a stray intake; clerk merges manually.
- **Body man photographs every car, including routine service** → the clerk drowns in intakes.
  Mitigation: one question on the capture screen ("אחרי תאונה? כן/לא") or an instruction to shoot
  accident cars only. Decide after watching real usage.

### Friction — where this lives or dies

The body man has to open the icon instead of WhatsApp. That is a habit change in someone who is not
our user and not our buyer. Part A does not depend on it; Part B does entirely.

---

## Validation gate

Mom Test — past behaviour and commitments only.

1. **Pilot garage:** "בפעם האחרונה שהגיע רכב אחרי תאונה — מי צילם, באיזה טלפון, ואיך זה הגיע לשמאי? מה
   השתבש?" Decides whether Part B is worth building at all.
2. **The appraiser:** will he ask his two garages to send photos through the link? A commitment, not
   a compliment — and it feeds the channel-3 success criterion in `go-to-market.md` (2 meetings in
   6 weeks).
3. **Zero-code probe:** the clerk can already upload photos to a claim and email them to the
   appraiser from the system. If she does not do it even when prompted, the pain is small.

Build order if the gate passes: **Part A alone**, observe, then Part B.

## Open questions

- Share-link expiry and whether the appraiser should see the event summary (helps him, widens exposure).
- Does a garage want the intake for **all** cars (drift toward CarTic's product) or accident cars only?
- Is "who shot this, and when" evidence the garage needs (pre-existing-damage disputes)? If yes,
  per-employee tokens and a visible capture timestamp move into scope.
- Pricing: does this belong to the 399₪ forms offer or to the paid claim-management pilot?
