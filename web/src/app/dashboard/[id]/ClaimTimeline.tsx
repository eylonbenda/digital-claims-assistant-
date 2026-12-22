import { EMAIL_COPY as C, emailTime } from "@/lib/email/copy";
import { displaySubject, insurerLabelForDomain, senderLabel, splitFooter, splitQuoted } from "@/lib/email/display";
import type { EmailRow } from "@/lib/email/load";
import { HANDLED_NONE, HANDLED_REDIRECTED, HANDLED_REPLIED, canUnassign } from "@/lib/email/pending";
import type { EmailProposal, EvidenceOnClaim } from "@/lib/email/proposal";
import { buildTimeline, timelineKeys, type TimelineEvent, type TimelineItem } from "@/lib/email/timeline";
import { HANDLING_LABEL } from "@/lib/handling/copy";
import { isHandlingStatus, type HandlingStatus } from "@/lib/handling/types";
import { EmailAttachments } from "../inbox/EmailAttachments";
import { ForwardNote } from "../inbox/ForwardNote";
import EmailActions from "./EmailActions";
import TimelineExpand from "./TimelineExpand";
import UnassignEmail from "./UnassignEmail";
import { ComposeLauncher, type ComposeDocument } from "./ComposeEmail";
import { replyRecipient, replySubject } from "@/lib/email/compose-send";
import { reachedInsurer, replyRecipients, type Recipient } from "@/lib/email/business-reply";
import { addressOf } from "@/lib/email/classify";

// One "אל:" / "עותק:" row of a business reply, the insurer's addresses marked.
function RecipientLine({ label, list }: { label: string; list: Recipient[] }) {
  if (list.length === 0) return null;
  return (
    <p className="text-xs text-muted">
      {label}{" "}
      {list.map((r, i) => (
        <span key={r.address}>
          {i > 0 && ", "}
          <bdi dir="ltr">{r.address}</bdi>
          {r.insurer && <span className="ms-1 font-medium text-emerald-700">✓ {C.insurerMark}</span>}
        </span>
      ))}
    </p>
  );
}

type Props = {
  emails: EmailRow[];
  events: TimelineEvent[];
  now: Date;
  claimId: string;
  insurerLabel: string | null;
  currentInsurer?: string | null;
  handlingEffective: HandlingStatus | null;
  claimClosed: boolean;
  demandAmount?: number | null;
  paidSoFar?: number | null;
  documents: ComposeDocument[];
  // When the insurer last got the whole claim (compose-files.ts sendCutoff), and every
  // document id the server knows, replaced ones included (to drop a replaced upload).
  composeSentCutoff: string | null;
  knownDocIds: string[];
  recipients: string[];
  // The addresses known to be the insurer's (insurerAddresses) — narrower than recipients.
  insurerAddresses: string[];
  defaultRecipient: string | null;
  ccLabel: string | null;
  // AI proposals per pending email id (showable only), and which evidence documents
  // the claim already holds — spec 2026-12-02-insurer-email-analysis.
  proposals?: Record<string, EmailProposal>;
  evidenceOnClaim?: EvidenceOnClaim;
  // A reminder due to an insurer that has gone quiet (lib/handling/nudge.ts): into the
  // insurer's own thread when it has written, else a new email under the claim's subject.
  nudge?: {
    headline: string;
    body: string;
    replyTo: { emailId: string; to: string; subject: string } | null;
  } | null;
};

// The claim's correspondence as a conversation, oldest first: what we sent on one
// side, what came back on the other, status changes and long waits in between.
// An email still waiting for the clerk is the loud one, with its status actions;
// automatic replies stay quiet. Spec: 2026-11-28-email-timeline-design.md.
export default function ClaimTimeline(p: Props) {
  const claim = { handlingEffective: p.handlingEffective, closed: p.claimClosed };
  const { items, hiddenCount, pendingCount } = buildTimeline(p.emails, p.events, { now: p.now, claim });
  const outboundRecipients = p.emails.filter((e) => e.direction === "outbound").flatMap((e) => e.to_addrs);
  const ctx = { claimInsurerLabel: p.insurerLabel, outboundRecipients };
  // The same list the inbound webhook judges a business reply against.
  const insurerAddresses = new Set(p.insurerAddresses.map((r) => addressOf(r).toLowerCase()).filter(Boolean));
  const canAct = !!p.handlingEffective && !p.claimClosed;

  const actions = (e: EmailRow) =>
    p.handlingEffective ? (
      <EmailActions
        claimId={p.claimId}
        email={{ id: e.id, body: e.text_body, attachments: e.attachments.map(({ id, filename }) => ({ id, filename })) }}
        effective={p.handlingEffective}
        demandAmount={p.demandAmount}
        paidSoFar={p.paidSoFar}
        proposal={p.proposals?.[e.id]}
        evidenceOnClaim={p.evidenceOnClaim}
        currentInsurer={p.currentInsurer}
      />
    ) : null;

  const compose = {
    claimId: p.claimId, documents: p.documents, sentCutoff: p.composeSentCutoff, knownDocIds: p.knownDocIds,
    showCompletions: p.handlingEffective === "docs_requested", ccLabel: p.ccLabel,
  };
  // Reply to an insurer-side email; only once the claim has gone out.
  const replyButton = (e: EmailRow) =>
    p.handlingEffective ? (
      <ComposeLauncher
        {...compose}
        label={C.reply}
        mode={{ replyTo: { emailId: e.id, to: replyRecipient(e), subject: replySubject(e.subject ?? "", p.claimId) } }}
      />
    ) : null;

  const render = (item: TimelineItem, key: string) => {
    if (item.kind === "gap") {
      return (
        <p key={key} className={`text-center text-xs ${item.waiting ? "font-medium text-amber-700" : "text-muted"}`}>
          — {item.waiting ? C.waitingDays(item.days) : C.gapDays(item.days)} —
        </p>
      );
    }
    if (item.kind === "status" || item.kind === "redirect") {
      const label =
        item.kind === "status"
          ? `${C.statusPrefix} ${HANDLING_LABEL[item.to]}`
          : C.redirected(item.from, item.to);
      return (
        <div key={key} className="text-center text-xs text-muted">
          <span className="rounded-full bg-canvas px-2.5 py-0.5 ring-1 ring-inset ring-line">{label}</span>
          <span className="ms-1.5">{emailTime(item.at, p.now)}</span>
          {item.note && <p className="mx-auto mt-1 line-clamp-3 max-w-prose whitespace-pre-wrap" dir="auto" title={item.note}>{item.note}</p>}
        </div>
      );
    }
    return <div key={key}>{bubble(item)}</div>;
  };

  function bubble(item: Extract<TimelineItem, { kind: "email" }>) {
    const e = item.email;
    const time = emailTime(e.received_at, p.now);

    if (e.direction === "outbound") {
      const to = e.to_addrs[0] ?? "";
      const label = insurerLabelForDomain(to) ?? p.insurerLabel ?? to;
      return (
        <div className="me-10 rounded-2xl rounded-ee-sm border border-brand/20 bg-brand-soft p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm font-medium text-ink">{C.sentTo(label)}</span>
            <span className="text-xs text-muted">{time}</span>
          </div>
          {e.delivery_failed && (
            <span className="mt-1 inline-block rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-800">
              {C.deliveryFailed}
            </span>
          )}
          <p className="mt-1 truncate text-xs text-muted" dir="auto">{displaySubject(e.subject) || C.noSubject}</p>
          {e.cc_addrs.length > 0 && (
            <p className="text-xs text-muted">
              {C.copyTo} <bdi dir="ltr">{e.cc_addrs.join(", ")}</bdi>
            </p>
          )}
          {e.attachments.length > 0 && <p className="text-xs text-muted">{C.attachmentsCount(e.attachments.length)}</p>}
          {e.text_body?.trim() && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs font-medium text-brand">{C.showSent}</summary>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink/80" dir="auto">{e.text_body}</p>
            </details>
          )}
        </div>
      );
    }

    const from = senderLabel(e.from_addr, ctx);
    const { own: message, quoted } = splitQuoted(e.text_body);
    const { own, footer } = splitFooter(message);
    const unassign = canUnassign(e) ? <UnassignEmail emailId={e.id} /> : null;

    if (item.ours) {
      const recipients = replyRecipients(e, insurerAddresses);
      // Set when this reply carried the completions and moved the claim (inbound webhook).
      const statusNote =
        e.handled_as && isHandlingStatus(e.handled_as) ? `${C.handledAs} ${HANDLING_LABEL[e.handled_as]}` : null;
      return (
        <div className="me-10 rounded-2xl rounded-ee-sm border border-brand/20 bg-brand-soft p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm font-medium text-ink">
              {C.fromBusiness} <bdi dir="ltr" className="text-xs font-normal text-muted">{e.from_addr}</bdi>
            </span>
            <span className="text-xs text-muted">{time}</span>
          </div>
          {displaySubject(e.subject) && <p className="truncate text-xs text-muted" dir="auto">{displaySubject(e.subject)}</p>}
          <RecipientLine label={C.replyTo} list={recipients.to} />
          <RecipientLine label={C.replyCc} list={recipients.cc} />
          {own && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink" dir="auto">{own}</p>}
          {quoted && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs font-medium text-brand">{C.showQuoted}</summary>
              <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted" dir="auto">{quoted}</p>
            </details>
          )}
          {e.attachments_dropped && (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {C.attachmentsDropped}
            </p>
          )}
          <EmailAttachments attachments={e.attachments} body={e.text_body} />
          {/* No known insurer address → nothing to judge against, no warning. */}
          {insurerAddresses.size > 0 && !reachedInsurer(e, insurerAddresses) && (
            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <p>{C.notToInsurer}</p>
              <p className="mt-1">
                {C.insurerKnownAt} <bdi dir="ltr">{[...insurerAddresses].join(", ")}</bdi>
              </p>
            </div>
          )}
          {(statusNote || unassign) && (
            <div className="mt-3 space-y-2 border-t border-brand/20 pt-3">
              {statusNote && <p className="text-xs text-muted">{statusNote}</p>}
              {unassign}
            </div>
          )}
        </div>
      );
    }

    if (item.auto) {
      return (
        <div className="ms-10 rounded-2xl rounded-es-sm border border-line bg-white/60 px-3 py-2">
          <details>
            <summary className="cursor-pointer list-none text-xs text-muted marker:content-none">
              {from} · {C.autoReply} · {time}
            </summary>
            {own && <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted" dir="auto">{own}</p>}
          </details>
          <ForwardNote status={e.forward_status} />
          <div className="mt-2">{replyButton(e)}</div>
          {(canAct || unassign) && (
            <div className="mt-2">
              <TimelineExpand label={canAct ? C.autoUpdateAnyway : C.unassign} align="start">
                <div className="space-y-2">
                  {canAct && actions(e)}
                  {unassign}
                </div>
              </TimelineExpand>
            </div>
          )}
        </div>
      );
    }

    const handledNote =
      e.handled_as && !item.pending
        ? e.handled_as === HANDLED_NONE
          ? C.handledNone
          : e.handled_as === HANDLED_REPLIED
            ? C.handledReplied
            : e.handled_as === HANDLED_REDIRECTED
            ? C.handledRedirected
            : `${C.handledAs} ${isHandlingStatus(e.handled_as) ? HANDLING_LABEL[e.handled_as] : e.handled_as}`
        : null;

    return (
      <div
        className={`ms-10 rounded-2xl rounded-es-sm p-3 ${
          item.pending ? "border-2 border-amber-400 bg-amber-50" : "border border-line bg-white"
        }`}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="flex flex-wrap items-center gap-2">
            <bdi className="text-sm font-medium text-ink">{from}</bdi>
            {item.pending && (
              <span className="rounded bg-amber-200 px-1.5 py-0.5 text-xs font-semibold text-amber-900">{C.pendingBadge}</span>
            )}
          </span>
          <span className="text-xs text-muted">{time}</span>
        </div>
        {displaySubject(e.subject) && <p className="truncate text-xs text-muted" dir="auto">{displaySubject(e.subject)}</p>}
        <ForwardNote status={e.forward_status} />
        {own ? (
          <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink" dir="auto">{own}</p>
        ) : (
          <p className="mt-2 text-sm text-muted">{C.noBody}</p>
        )}
        {footer && (
          <details className="mt-1">
            <summary className="cursor-pointer text-xs text-muted">{C.showFooter}</summary>
            <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted" dir="auto">{footer}</p>
          </details>
        )}
        {quoted && (
          <details className="mt-1">
            <summary className="cursor-pointer text-xs font-medium text-brand">{C.showQuoted}</summary>
            <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted" dir="auto">{quoted}</p>
          </details>
        )}
        {e.attachments_dropped && (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {C.attachmentsDropped}
          </p>
        )}
        <EmailAttachments attachments={e.attachments} body={e.text_body} />
        {(item.pending || handledNote || unassign || p.handlingEffective) && (
          <div className="mt-3 space-y-2 border-t border-line pt-3">
            {/* The one automatic match made on a plate: say so, so a wrong one is noticed and undone. */}
            {e.match_method === "plate_insurer" && <p className="text-xs text-muted">{C.matchedByPlate}</p>}
            {item.pending && actions(e)}
            {handledNote && <p className="text-xs text-muted">{handledNote}</p>}
            {replyButton(e)}
            {unassign}
          </div>
        )}
      </div>
    );
  }

  const keys = timelineKeys(items);
  const hidden = items.slice(0, hiddenCount);
  const visible = items.slice(hiddenCount);
  const hiddenEntries = hidden.filter((i) => i.kind !== "gap").length;

  return (
    <section id="correspondence" className="scroll-mt-4">
      <h2 className="mb-3 text-lg font-semibold text-zinc-900">
        {p.insurerLabel ? C.timelineWith(p.insurerLabel) : C.correspondenceTitle}
        <span className="mr-1 text-sm font-normal text-zinc-400">({p.emails.length})</span>
        {pendingCount > 0 && (
          <span className="mr-2 text-sm font-medium text-amber-700">· {C.pendingCount(pendingCount)}</span>
        )}
      </h2>
      {canAct && p.nudge && (
        <div className="mb-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-medium text-amber-800">{p.nudge.headline}</p>
          <ComposeLauncher
            {...compose}
            label={C.nudgeInsurer}
            initialBody={p.nudge.body}
            nudge
            mode={
              p.nudge.replyTo
                ? { replyTo: p.nudge.replyTo }
                : { new: { recipients: p.recipients, defaultRecipient: p.defaultRecipient } }
            }
          />
        </div>
      )}
      {p.handlingEffective && p.recipients.length > 0 && (
        <div className="mb-3">
          <ComposeLauncher
            {...compose}
            label={C.newEmail}
            mode={{ new: { recipients: p.recipients, defaultRecipient: p.defaultRecipient } }}
          />
        </div>
      )}
      <div className="space-y-3">
        {hidden.length > 0 && (
          <TimelineExpand label={C.showEarlier(hiddenEntries)}>
            <div className="space-y-3">{hidden.map((it, i) => render(it, keys[i]))}</div>
          </TimelineExpand>
        )}
        {visible.map((it, i) => render(it, keys[hiddenCount + i]))}
      </div>
    </section>
  );
}
