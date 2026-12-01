# Completions sent from the business mailbox → status "sent" (short design)

Approved approach: 2026-11-30. Follows the reply-from-claim design (`2026-11-30-reply-from-claim-design.md`).

## Why
When the insurer asks for completions (`docs_requested`), the clerk often answers from her own mailbox: she replies to our `[OpenTik]` copy and attaches the files. The claim stays on "המבטחת ביקשה השלמות", and both the next action and the task keep saying "send the completions" after she already has. Replying from inside the system already moves the claim back to `sent` (the completions box is checked by default). Her own mailbox should get the same result.

## Goals
- A completions reply from the business mailbox moves the claim to `sent` with no click.
- A reply that never reached the insurer is visible as such.

## Non-goals
- Filing the reply's attachments as claim documents (approach 3, set aside).
- Any change to how the mail itself is delivered.

## Anti-goal
Marking `sent` when the insurer never got the mail. Before #171 a reply to our copy reached only us. A false "sent" hides a request that is still open.

## Approaches
1. **Auto-update on ingest** — chosen. Same behavior as the in-system send, and nothing left for the clerk to do.
2. One-click suggestion in the next action. Safer, but it is one more task for the clerk, and the in-system path already decided "checked by default".
3. Approach 1 plus filing the attachments as documents through the AI classifier. Useful, but bigger, and it touches document classification. Left for later.

## Design
**Trigger** (in the inbound webhook, after `ingestInbound` returns `stored`). All of these must hold:
- the email `isBusinessReply` (inbound, `kind === "business"`, not a forward);
- it is matched to a claim;
- it carries at least one real attachment (an attachment row, excluding inline images that the body references as `[cid:…]`, i.e. signature logos), or its files were dropped as over the inbound budget (`attachments_dropped`): they were sent, only not stored;
- the claim's effective handling status is `docs_requested`;
- an insurer address is among its To/Cc: `insurerAddresses(claimEmails, confirmedRecipients)` intersects the reply's `to_addrs ∪ cc_addrs`. *Revised after review:* this is narrower than the compose allow-list (`allowedRecipients`), which takes anyone who ever mailed the alias (an appraiser, the client). Counted: the submission's confirmed recipient, and the sender and Reply-To of an inbound message that is from an insurer domain or that the clerk set a handling status from.

The same check also runs when the clerk files an unmatched message on a claim from the inbox (`POST /api/emails/[id]/assign`). A business reply whose subject lacked the claim's short id arrives unmatched, and would otherwise never be checked.

**Effect.**
- `planHandlingUpdate({ to: "sent", … })` + `applyHandlingPlan(svc, claim, plan, { emailId: <the reply's id> })`. This is the same write path as `PATCH /handling` and the in-system send, so tasks, checklist and the `handling_changed` event behave the same.
- The reply is marked handled as `sent`, so its bubble shows "עודכן לפי המייל: נשלחה למבטחת".
- Undo is the existing revert.
- Never fails the webhook: errors go to `reportError`, and the email stays stored.

**Warning** (render time, in `ClaimTimeline`). On a business-reply bubble whose To/Cc contains none of the `insurerAddresses` (no warning when the claim has none): "התשובה לא נשלחה למבטחת — המבטחת לא מופיעה בנמענים". *My call:* the warning shows with or without an attachment, because a text reply that never reached the insurer is just as lost.

## Left to the builder
- The exact copy for the bubble note; the warning wording above is a proposal.
- Where the predicate lives. Suggested: a pure `completionsFromBusinessReply(…)` next to `compose-send.ts`, with unit tests for each condition. The route only wires it.
- No migration: every column needed exists (`to_addrs`, `cc_addrs`, attachments, `handled_as`).
