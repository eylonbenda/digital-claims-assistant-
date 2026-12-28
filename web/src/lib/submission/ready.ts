import type { ComputedItem } from "@/lib/claims/checklist";
import type { HandlingStatus } from "@/lib/handling/types";
import type { ClaimType } from "@/lib/tasks/types";

/** Not sent yet, track known, and nothing that blocks the send is missing. */
export function isReadyToSend(i: {
  claimType: ClaimType;
  handlingEffective: HandlingStatus | null;
  checklist: ComputedItem[];
}): boolean {
  if (i.claimType === "unknown" || i.handlingEffective) return false;
  // Milestones are excluded: on the settlement track route_approved is a
  // blocking milestone that can only be ticked AFTER the approval request
  // goes out, so counting it would make the prepare action unreachable.
  return !i.checklist.some((item) => item.blocking && !item.done && item.kind !== "milestone");
}
