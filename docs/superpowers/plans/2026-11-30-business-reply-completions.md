# Business-mailbox completions → "sent" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A completions reply that the clerk sends from her own mailbox moves a `docs_requested` claim to `sent`. A reply that left the insurer off its recipients shows a warning.

**Architecture:**
- A pure predicate decides, in `lib/email/business-reply.ts`.
- A small loader/applier with the service client acts, in `lib/email/business-reply-apply.ts`. It reuses `planHandlingUpdate` + `applyHandlingPlan`, the same write path as `PATCH /handling` and the in-system send.
- The inbound webhook calls it after a stored business reply, best effort.
- `ClaimTimeline` shows the handled note and the warning on the business bubble.

**Tech Stack:** Next.js 16 route handlers, TypeScript, Supabase JS, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-business-reply-completions-design.md`

## Global Constraints
- No migration. The columns used already exist: `to_addrs`, `cc_addrs`, `claim_email_attachments`, `handled_as`.
- The webhook's response contract is unchanged: a failure in this step never turns a stored message into a non-200. Use `reportError(WHERE, err, { claimId, step: "completions" })`.
- "Insurer address" means exactly `allowedRecipients(emails, confirmedRecipients)` from `lib/email/compose-send.ts`. Do not build a second list.
- Address comparison: `addressOf(x).toLowerCase()` on both sides; To and Cc both count.
- An attachment whose lower-cased filename is in `inlineImageNames(text_body)` (`lib/email/display.ts`) is a signature image, not a completion.
- UI strings in Hebrew, identifiers in English. Warning copy, verbatim: `התשובה לא נשלחה למבטחת — המבטחת לא מופיעה בנמענים`.
- Repo is public: fixtures use fictional values only (`@insurer.example.com`, `12345678`).
- Files are CRLF; keep each file's existing line endings.

## Review Focus
1. A second business reply after the claim is already `sent` → nothing happens and nothing is reported as an error (Task 1 test).
2. A reply whose only attachment is the signature logo (`[cid:logo.png@…]`) → no transition (Task 1 test).
3. The insurer is only in Cc, or the To has a display name and different case (`"Dana" <DANA@Insurer.example.com>`) → counts as reached (Task 1 test).
4. A forward (`FW:`) from the business mailbox carrying attachments → no transition, because it is not a reply (Task 1 test).
5. The provider redelivers the webhook → ingest returns `duplicate` and the applier is not called again. A concurrent manual transition → `conflict`, no error (Task 2 route test, Task 1 applier test).

---

### Task 1: Decide and apply (pure predicate + applier)

**Files:**
- Create: `web/src/lib/email/business-reply.ts`, `web/src/lib/email/business-reply.test.ts`
- Create: `web/src/lib/email/business-reply-apply.ts`, `web/src/lib/email/business-reply-apply.test.ts`
- Modify: `web/src/app/api/claims/[id]/emails/send/route.ts`. Replace its inline confirmed-recipients read and the `allowedRecipients` call with `loadAllowedRecipients`, with no behavior change.

**Interfaces:**
- Consumes:
  - `isBusinessReply(email)` from `./pending`
  - `allowedRecipients(emails, confirmed)` from `./compose-send`
  - `inlineImageNames(body)` and `addressOf` from `./display` / `./classify`
  - `loadClaimEmails(client, claimId)` from `./load`
  - `effectiveHandling(status, checklist, claimType)`
  - `planHandlingUpdate({ to: "sent", current, docs, now })`
  - `applyHandlingPlan(svc, claim, plan, { emailId, where })`
- Produces:
  - `reachedInsurer(email: Pick<EmailRow, "to_addrs" | "cc_addrs">, allowed: Set<string>): boolean`
  - `realAttachmentCount(email: Pick<EmailRow, "attachments" | "text_body">): number`
  - `completionsFromBusinessReply(input: { email: EmailRow; effective: HandlingStatus | null; allowed: Set<string> }): boolean`
  - `loadAllowedRecipients(client: SupabaseClient, claimId: string, emails: EmailRow[]): Promise<Set<string>>`
  - `markCompletionsFromBusinessReply(svc: SupabaseClient, ids: { claimId: string; emailId: string }, now?: Date): Promise<"applied" | "skipped" | "conflict">`

- [ ] **Step 1: Write failing tests for the predicate** (`business-reply.test.ts`). Base fixture:
  - a business reply: `direction: "inbound"`, `kind: "business"`, subject `"[OpenTik] RE: הודעה על תאונה — רכב 12345678"`
  - one attachment `{ id: "a1", filename: "license.jpg", url: null }`
  - `to_addrs: ["claims@insurer.example.com"]`, `cc_addrs: []`
  - `allowed = new Set(["claims@insurer.example.com"])`, `effective: "docs_requested"`

  Tests:
  - `applies: business reply + real attachment + insurer in To + docs_requested` → `true`
  - `insurer only in Cc counts` → `true`
  - `display name and case are ignored` (`to_addrs: ['"Dana" <CLAIMS@Insurer.example.com>']`) → `true`
  - `not when the insurer is not a recipient` (`to_addrs: ["office@garage.example.com"]`) → `false`, and `reachedInsurer` → `false`
  - `not when the only attachment is the signature image` (body contains `[cid:logo.png@01DA]`, attachment `logo.png`) → `false`, and `realAttachmentCount` → `0`
  - `not with no attachment` → `false`
  - `not for a forward` (subject `"FW: הודעה"`) → `false`
  - `not for an insurer email` (`kind: "insurer"`) → `false`
  - `not unless docs_requested` (`effective: "sent"`, and `null`) → `false`

- [ ] **Step 2: Run** `npx vitest run src/lib/email/business-reply.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement** `business-reply.ts` with the three exports above.

- [ ] **Step 4: Run** the same command → PASS.

- [ ] **Step 5: Write failing tests for the applier** (`business-reply-apply.test.ts`). Use a fake Supabase client in the style of the existing route/store tests, and mock `@/lib/handling/persist`.
  - `applies and passes the reply's emailId` → `applyHandlingPlan` called once with `opts.emailId === "e1"` and a plan whose `update.handling_status === "sent"`; result `"applied"`
  - `skipped when the claim is not docs_requested` → result `"skipped"`, `applyHandlingPlan` not called
  - `skipped when the email is not on the claim` (id not in `loadClaimEmails` result) → `"skipped"`
  - `conflict is returned, not thrown` (`applyHandlingPlan` resolves `{ ok: false, conflict: true }`) → `"conflict"`
  - `an applyHandlingPlan error throws` (resolves `{ ok: false, error }`) → rejects, so the caller reports it

- [ ] **Step 6: Run** `npx vitest run src/lib/email/business-reply-apply.test.ts` → FAIL.

- [ ] **Step 7: Implement** `business-reply-apply.ts`. `markCompletionsFromBusinessReply` does the following:
  - Reads the claim with `svc`: `id, handling_status, checklist_state, claim_type, status, summary_json`. A missing claim → `"skipped"`.
  - Loads `loadClaimEmails(svc, claimId)` and finds `emailId` in it.
  - Builds `allowed` with `loadAllowedRecipients`. That function reads `claim_events` of type `submission_confirmed` and takes `payload_json.recipient` strings, exactly as the send route does today.
  - Computes `effective`, reads `claim_documents.type` for `docs`, plans `to: "sent"`, and calls `applyHandlingPlan` with `{ emailId, where: "/api/inbound/email" }`.
  - A `{ error }` from `planHandlingUpdate` → `"skipped"`.

- [ ] **Step 8: Switch the send route to `loadAllowedRecipients`** (it passes its RLS `supabase` client). Run `npx vitest run src/lib/email src/app/api/claims` → PASS.

- [ ] **Step 9: Commit**
```bash
git add web/src/lib/email/business-reply*.ts "web/src/app/api/claims/[id]/emails/send/route.ts"
git commit -m "feat(email): completions from the business mailbox move the claim to sent"
```

### Task 2: Webhook wiring + timeline warning

**Files:**
- Modify: `web/src/app/api/inbound/email/route.ts`. After the forward-status block, inside `result.outcome === "stored"`, call the applier.
- Modify: `web/src/app/api/inbound/email/route.test.ts`
- Modify: `web/src/app/dashboard/[id]/ClaimTimeline.tsx` (the `item.ours` bubble), `web/src/lib/email/copy.ts`

**Interfaces:**
- Consumes: `markCompletionsFromBusinessReply`, `reachedInsurer` (Task 1); `IngestResult` stored fields `kind`, `claimId`, `emailId`.
- Produces: `EMAIL_COPY.notToInsurer` (the warning string verbatim from Global Constraints).

- [ ] **Step 1: Write failing route tests** (mock `@/lib/email/business-reply-apply`, following the file's existing mocking pattern):
  - `a stored business reply on a claim runs the completions check` → called once with `{ claimId, emailId }`
  - `an insurer email does not` (`kind: "insurer"`) → not called
  - `a business reply with no claim does not` (`claimId: null`) → not called
  - `a duplicate delivery does not` (ingest outcome `duplicate`) → not called
  - `a failure there still answers 200` (mock rejects) → response 200, `reportError` called with `step: "completions"`

- [ ] **Step 2: Run** `npx vitest run src/app/api/inbound/email/route.test.ts` → FAIL.

- [ ] **Step 3: Wire it** in the route: `if (result.kind === "business" && result.claimId)` → `try { await markCompletionsFromBusinessReply(createServiceClient(), { claimId: result.claimId, emailId: result.emailId }) } catch (err) { await reportError(WHERE, err, { claimId: result.claimId, step: "completions" }) }`. Run → PASS.

- [ ] **Step 4: Timeline.** In the `item.ours` bubble, below `EmailAttachments`:
  - When `p.recipients.length > 0 && !reachedInsurer(e, new Set(p.recipients.map((r) => addressOf(r).toLowerCase())))`, show an amber box (same classes as the `attachmentsDropped` note) with `C.notToInsurer`.
  - When `e.handled_as` is a handling status (`isHandlingStatus`), show `${C.handledAs} ${HANDLING_LABEL[e.handled_as]}` as `text-xs text-muted`, in the existing bottom section next to `unassign`.
  - With no known insurer address (`p.recipients` empty), show no warning: there is nothing to judge against.

- [ ] **Step 5: Verify:** `npx vitest run` (all pass), `npx tsc --noEmit -p .` (clean), `npm run build` (green).

- [ ] **Step 6: Docs + commit.** Add a line under the email section of `docs/app-map.md` and a breadcrumb in `docs/status.md`, then:
```bash
git add web/src docs
git commit -m "feat(claim): warn when a business reply left the insurer off; show its status note"
```
