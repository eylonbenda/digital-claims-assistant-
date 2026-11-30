"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RESTORE_FAILED, UNDO_REPLACE, replacedLabel } from "./replaced-copy";

// Under an upload that replaced an older file of the same type: says so, and
// "ביטול" brings the old one back (both are then in force). Spec:
// docs/superpowers/specs/2026-11-30-compose-upload-replace-design.md
export default function ReplacedNote({
  claimId, type, replaced, onUndone,
}: {
  claimId: string;
  type: string;
  replaced: { id: string }[];
  onUndone?: () => void;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "undone" | "error">("idle");
  if (!replaced.length || state === "undone") return null;

  async function undo() {
    setState("busy");
    for (const r of replaced) {
      const res = await fetch(`/api/claims/${claimId}/documents/${r.id}/restore`, { method: "POST" }).catch(() => null);
      if (!res?.ok) {
        setState("error");
        return;
      }
    }
    setState("undone");
    onUndone?.();
    router.refresh();
  }

  return (
    <span className="block text-xs text-zinc-600">
      {replacedLabel(type)} ·{" "}
      <button
        type="button"
        onClick={undo}
        disabled={state === "busy"}
        className="font-medium text-brand hover:underline disabled:opacity-50"
      >
        {UNDO_REPLACE}
      </button>
      {state === "error" && <span className="ms-2 text-red-600">{RESTORE_FAILED}</span>}
    </span>
  );
}
