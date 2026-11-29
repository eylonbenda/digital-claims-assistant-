// Whether an inbound email also reached the business's own mailbox (migration 017).
// A failed copy is the one that matters: the clerk working from her mailbox will
// never see that email, so it is shown in red.
import { EMAIL_COPY as C } from "@/lib/email/copy";
import type { ForwardStatus } from "@/lib/email/forward";

export function ForwardNote({ status }: { status: ForwardStatus | null }) {
  if (!status) return null;
  const failed = status === "failed" || status === "no_mailbox";
  return (
    <p className={`mt-0.5 text-xs ${failed ? "font-medium text-red-700" : "text-muted"}`}>
      <span aria-hidden="true">{failed ? "⚠ " : "✓ "}</span>
      {C.forward[status]}
    </p>
  );
}
