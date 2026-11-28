"use client";

import { useState } from "react";

// Shows its (server-rendered) children only once the label is clicked. Used for
// the collapsed start of a long timeline and for acting on an automatic reply.
export default function TimelineExpand({
  label,
  align = "center",
  children,
}: {
  label: string;
  align?: "center" | "start";
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (open) return <>{children}</>;
  return (
    <div className={align === "center" ? "text-center" : ""}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs font-medium text-brand underline-offset-2 hover:underline"
      >
        {label}
      </button>
    </div>
  );
}
