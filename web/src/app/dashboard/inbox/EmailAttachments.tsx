// An email's attachment chips, shared by the claim timeline and the inbox card.
// Images the body embeds inline (a signature logo) go behind a fold rather than
// away: an inline image can also be a pasted photo, so it stays one click away.
import { inlineImageNames } from "@/lib/email/display";
import { EMAIL_COPY as C } from "@/lib/email/copy";

type Attachment = { id: string; filename: string; url: string | null };

function Chips({ items }: { items: Attachment[] }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-2">
      {items.map((a) => (
        <li key={a.id}>
          {a.url ? (
            <a
              href={a.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center gap-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs text-ink hover:border-brand hover:text-brand"
            >
              <span aria-hidden="true">📎</span>
              <span className="truncate" dir="auto">{a.filename || "file"}</span>
            </a>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-muted">
              <span dir="auto">{a.filename || "file"}</span> · {C.linkUnavailable}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function EmailAttachments({ attachments, body }: { attachments: Attachment[]; body: string | null }) {
  if (attachments.length === 0) return null;
  const inlineNames = inlineImageNames(body);
  const isInline = (a: Attachment) => inlineNames.has((a.filename ?? "").toLowerCase());
  const files = attachments.filter((a) => !isInline(a));
  const inline = attachments.filter(isInline);
  return (
    <>
      {files.length > 0 && <Chips items={files} />}
      {inline.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted">{C.inlineImages(inline.length)}</summary>
          <Chips items={inline} />
        </details>
      )}
    </>
  );
}
