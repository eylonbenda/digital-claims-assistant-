# Digital Claims Assistant — עוזר התביעות הדיגיטלי

AI claims-collection + management system for the Israeli businesses that handle car-accident claims — **insurance agents and garages (מוסכים)** — built with Claude.

> This file is the always-loaded project brief. The `docs/` folder is the **live source of truth** — several docs are updated more often than this brief, so when a detail here disagrees with a doc, trust the doc.

## What it is
A client who had a car accident messages their agent ("עברתי תאונה"). The system runs the full info-collection flow (injuries, car photos, driver's license, vehicle registration, 3rd-party details, event summary), classifies the claim, auto-fills the **"הודעה על תאונה"** (accident-notice) form, and hands the agent an organized, ready-to-handle case file + a status dashboard. Replaces hours of WhatsApp/phone chasing. It is a claim *management* system, not just collection.

## Stage
Validation-first, with a warm design partner. **Customer zero is a garage, not an insurance agent** — that is who the pilot has run with since 2026-07-19 and who the pricing conversation is with. Both segments are deliberately in scope; the garage came first because that was the warm contact, not by design. Goal: prove a customer will **pay** before building heavily. Current status lives in `docs/validation-guide.md` and `docs/assumptions-canvas.md`.

## Stack (approved)
Next.js + TypeScript + Supabase (Postgres/Auth/Storage) + Anthropic Claude SDK + Vercel. Hebrew/RTL from day one. Handles sensitive PII (ID, license) under חוק הגנת הפרטיות.

## Conventions
- **Doc language:** technical docs (`architecture.md`, `flow.md`, `mvp-scope.md`) in **English**; domain/customer docs (`claim-management.md`, `form-field-map.md`, `validation-guide.md`) in **Hebrew**. Keep Hebrew domain terms everywhere ("הודעה על תאונה", "מי אשם", insurer names).
- **When building:** English code identifiers + Hebrew UI strings.
- Primary developer is a senior backend dev — keep explanations concise and peer-level.

## Workflow (Claude sessions)
Standing rule for this repo: **branch + PR per change — never commit to `main` directly.** For each feature/fix you complete, cut a branch off `main` (`feat/…` · `fix/…` · `docs/…` · `chore/…`), commit there, push, and open a PR with `gh pr create`. This is **pre-authorized** — do it without asking each time (`gh` is authed as `eylonbenda`; remote `origin` = `eylonbenda/digital-claims-assistant-`). **Before `gh pr create` on any PR that touches `web/`, `poc/` or `.pdfwork/`, run the `doc-sync` skill yourself and commit its doc fixes on the same branch** — that run is billed to the Claude subscription. The CI **doc-sync** Action no longer runs on every PR (it billed the API key ~$36/month); it runs only when the `doc-sync` label is added, as a fallback for PRs not built in a Claude session. **Leave the PR for the user to review/merge — don't self-merge unless asked.** Scope commits tightly; end messages with a `Co-Authored-By: Claude <model> <noreply@anthropic.com>` trailer naming the model that wrote it.

**Several Claude sessions often run on this repo at once, sharing the main checkout** — its branch and uncommitted files can change under you mid-session (observed 2026-09-28). So: never `git switch`/`checkout`/`stash` in the main checkout; do branch work in a worktree under `.claude/worktrees/<name>` (`git worktree add .claude/worktrees/<name> -b <branch> origin/main`), and check `git worktree list` before assuming what's checked out where. A fresh worktree has no `web/node_modules`.

## Domain essentials
A claim has 4 tracks (`claim_type`): `own_policy`, `third_party_report` ("דוח פרטי"), `third_party_settlement` ("הסדר"), and `unknown` (default, revisable). AI proposes the classification, the agent confirms. Third-party is the sharpest differentiation. Accident-notice forms are per-insurer but ~80% shared fields, and are flat PDFs (no AcroForm) → fill via **text overlay at coordinates**, not field-fill. Details in `docs/claim-management.md` + `docs/form-field-map.md`.

## Traps (unguessable from the code — remember these)
- **`agents` / `agent_id` do not mean "insurance agent".** They are the business handling the claim — an agent **or** a garage. The only pilot customer is a **garage**, and the person actually doing the work is an employee (a פקידה), while the person who signs and pays is the owner. Buyer ≠ user: pitch the owner on jobs captured and cash cycle, not on his employee's saved hours. The schema keeps the `agents` name for now — renaming buys nothing and costs a migration.
- **DB migrations are never applied automatically.** Deploying ships code, not schema: every `web/db/migrations/NNN_*.sql` is pasted into the Supabase SQL editor by hand — dev *and* prod. When a change adds one, say so explicitly in the handoff. A forgotten migration deploys green and 500s at runtime. Checklist in `docs/status.md`.
- **Draw Hebrew in logical order — do NOT reverse the string.** pdf-lib + fontkit shape RTL themselves; manual reversal looks right in code and renders as gibberish. But fontkit reverses the *whole* string, LTR runs included — so all form text must go through the engine's `drawRightAnchored` (`formfill/bidi.ts` splits direction runs), never a bare `page.drawText`, or "כביש 75" prints as "כביש 57". Test template QA with multi-digit numbers inside Hebrew.
- **Anthropic SDK work → consult the `claude-api` skill first** (model IDs, SDK surface). Never assert model facts from memory.
- **This Next.js is v16** — per `web/AGENTS.md`, read `web/node_modules/next/dist/docs/` before writing Next code.
- **URL-mirrored UI state must be read from `useSearchParams`, not seeded from a server prop.** Server-seeded `useState` + `history.replaceState` looks right, but Back restores the router's cached payload for the *old* URL, so the filter/page silently resets. That is how `?p=` broke before 2026-10-31. Pattern: `useUrlPage` / `useUrlStage` in `web/src/app/dashboard/Pager.tsx`.
- The file once named `docs/accidentStatementPdf/כלל_טופס_תאונה.pdf` was actually **מנורה** (now renamed `מנורה_טופס_תאונה.pdf`). The real כלל form is `כלל_טופס-הודעה.pdf` — a 9-page claim kit; only pages 3–5 are the fillable form.

## Docs index
| Doc | Answers |
|---|---|
| `docs/status.md` | **read first when resuming** — where we are + next step, deploy topology, promote-to-prod checklist |
| `docs/mvp-scope.md` | locked MVP scope + build order |
| `docs/flow.md` | claim lifecycle, collection flow, state machine, edge cases |
| `docs/architecture.md` | components, data model (`web/db/schema.sql`), AI design, security — the *why* |
| `docs/app-map.md` | where the code lives + how to run it — module map, API routes, build/assets — the *where* |
| `docs/claim-management.md` | claim tracks, classification, accident-notice form, task workflows |
| `docs/form-field-map.md` | canonical field schema, per-insurer coordinate map, `.pdfwork/` coordinate lab |
| `docs/regulatory-clock.md` | SLA / limitation deadlines that source task due-dates |
| `docs/ai-doc-validation.md` | **spec, not built** — AI vision validation of uploaded documents |
| `docs/insurer-coverage-lookup.md` | **research, not built** — finding an unknown third-party insurer by plate + date via insurers' public lookup pages; per-insurer status, geo-blocking, build options |
| `docs/garage-photo-intake.md` | appraiser (שמאי) share link — **Part A, built** (read-only car photos + report upload, migration 020) · garage photographs the car on arrival via a per-business capture link — **Part B, built** (migration 023); CarTic reference, validation gate |
| `docs/research/claimai/` | competitor research on ClaimAI (claimai.co.il) — product, pricing, company, comparison vs us, trial-account test plan; raw notes in `notes/` |
| `docs/email-relay-pilot-setup.md` | customer-facing (Hebrew) setup steps for the email-relay spike — Outlook redirect rule + 365 forwarding policy |
| `docs/validation-guide.md` | Mom Test interview kit |
| `docs/assumptions-canvas.md` | assumption tracker |
| `docs/go-to-market.md` | marketing + customer-recruitment plan (garages): 399₪ forms offer, paid-only claim-management pilot, channels, 90-day targets |
| `docs/accidentStatementPdf/` | the source insurer PDFs — 17 files / 16 insurers (inventory + traps in `form-field-map.md`) |
| `poc/README.md` | the original coordinate-mapping method write-up |
| `training/README.md` | scripted training videos — how to re-record one (`npm run record`), the dev-only guard, how to add a video |
