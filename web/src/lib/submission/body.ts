import { toILDate } from "@/lib/dates";
import type { SubmissionClaim } from "./compose";

/** The cover note around its attachment list: what comes before it, and the sign-off. */
export type BodyParts = { head: string; tail: string };

// The note with the list of the files that actually go out. Pure and client-safe:
// the send panel rebuilds the text when the clerk adds or drops a file.
export function joinBody(parts: BodyParts, attachmentLabels: string[]): string {
  const list = attachmentLabels.length
    ? `\n\nהמסמכים המצורפים:\n${attachmentLabels.map((l) => `- ${l}`).join("\n")}`
    : "";
  return `${parts.head}${list}\n\n${parts.tail}`;
}

// Deterministic Hebrew cover note (wa.ts style — no LLM in the send loop).
export function buildBody(c: SubmissionClaim, attachmentLabels: string[]): string {
  return joinBody(bodyParts(c), attachmentLabels);
}

export function bodyParts(c: SubmissionClaim): BodyParts {
  const date = c.eventDate ? toILDate(c.eventDate) : "לא ידוע";
  const who = c.agencyName || "משרדנו";
  const lines: string[] = ["שלום רב,", ""];

  if (c.claimType === "own_policy") {
    lines.push(
      `מצורפת הודעה על תאונה מיום ${date} ברכב ${c.ourPlate ?? ""}, על שם ${c.clientName ?? ""}.`.replace(/\s+/g, " ").trim(),
    );
    lines.push("נבקש לפתוח תביעה ולעדכן אותנו במספר התביעה ובהמשך הטיפול.");
  } else if (c.claimType === "third_party_settlement") {
    lines.push(
      `בהמשך לאירוע מיום ${date} בו היה מעורב רכב מבוטחכם ${c.tpPlate ?? ""}, נבקש אישור הסדר לתיקון רכב ${c.ourPlate ?? ""} על שם ${c.clientName ?? ""}.`.replace(/\s+/g, " ").trim(),
    );
  } else {
    lines.push(
      `בהמשך לאירוע מיום ${date} בו היה מעורב רכב מבוטחכם ${c.tpPlate ?? ""}, מצורפת דרישתנו לפיצוי בגין הנזק לרכב ${c.ourPlate ?? ""} על שם ${c.clientName ?? ""}.`.replace(/\s+/g, " ").trim(),
    );
    lines.push("נבקש אישור קבלה, מספר תביעה ועדכון על המשך הטיפול.");
  }

  return { head: lines.join("\n"), tail: `בברכה,\n${who}` };
}
