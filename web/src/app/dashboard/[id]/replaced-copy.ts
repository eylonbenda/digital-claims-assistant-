import { docLabel } from "@/lib/claims/doc-labels";

/** "החליף את רישיון רכב הקודם" — shown under an upload that replaced an older file. */
export const replacedLabel = (type: string): string => `החליף את ${docLabel(type)} הקודם`;
export const UNDO_REPLACE = "ביטול";
export const RESTORE = "שחזר";
export const RESTORE_FAILED = "השחזור נכשל — נסו שוב";
export const replacedSection = (n: number): string => `הוחלפו (${n})`;
