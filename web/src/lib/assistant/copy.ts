// The worklist's Hebrew: per kind, the row's line and the fact behind it.
import { docsRequestedLine } from "@/lib/cockpit/copy";
import { activityAgo, sendActionLine } from "@/lib/dashboard/copy";
import { ilDay, nudgeHeadline, type NudgeState } from "@/lib/handling/nudge";
import type { SendItem } from "@/lib/outbound/queue";
import type { WorkKind } from "./actions";

export type RowCopy = { line: string; why: string };

const daysHe = (n: number) => (n === 1 ? "יום אחד" : `${n} ימים`);

export const ROW_COPY = {
  insurer_email: (receivedAt: string, now: Date) => ({
    line: "הגיע מייל מהמבטחת ומחכה לך",
    why: `המייל הגיע ${activityAgo(receivedAt, now)}. צריך לקרוא ולעדכן מה המבטחת ענתה.`,
  }),
  docs_requested: (note: string | null) => ({
    line: docsRequestedLine(note),
    why: "המבטחת לא תמשיך עד שיישלחו ההשלמות.",
  }),
  rejected: () => ({
    line: "המבטחת דחתה את התביעה",
    why: "צריך להחליט אם לערער או להעביר לעורך דין.",
  }),
  ready_to_send: () => ({
    line: "כל המסמכים הגיעו, אפשר לשלוח למבטחת",
    why: "שום דבר לא חסר בתיק והוא עוד לא נשלח.",
  }),
  classify: () => ({
    line: "הלקוח סיים למלא, צריך לאשר מסלול",
    why: "בלי מסלול אי אפשר להכין את התביעה לשליחה.",
  }),
  insurer_silent: (state: NudgeState) => ({
    line: nudgeHeadline(state),
    why: `${state.sentAt ? `התביעה נשלחה ב-${ilDay(state.sentAt)}. ` : ""}המילה האחרונה הייתה לפני ${daysHe(state.daysSilent)}.`,
  }),
  client_call: () => ({
    line: "הלקוח לא מגיב, עדיף להתקשר",
    why: "נשלחו כבר 3 תזכורות או יותר ולא הגיע מסמך.",
  }),
  client_silent: (send: SendItem, now: Date) => ({
    line: sendActionLine({ taskKey: send.task_key, docLabels: send.doc_labels, lastSentAt: send.last_sent_at }, now),
    why: send.last_sent_at ? `התזכורת האחרונה נשלחה ${activityAgo(send.last_sent_at, now)}.` : "עוד לא נשלחה תזכורת.",
  }),
  appraiser_silent: (linkAt: string) => ({
    line: "דוח השמאי עוד לא הגיע",
    why: `הקישור לשמאי נוצר ב-${ilDay(linkAt)}, ומאז לא התקבל דוח.`,
  }),
  task: (title: string, dueAt: string) => ({
    line: title,
    why: `המשימה הייתה אמורה להסתיים ב-${ilDay(dueAt)}.`,
  }),
  no_update: (days: number, answerOwed: boolean) => ({
    line: `אין תזוזה בתיק כבר ${daysHe(days)}`,
    why: answerOwed
      ? "לא היה שום עדכון בתיק, ולכן כדאי לבדוק מה קורה איתו."
      : "אף אחד לא חייב לנו תשובה, ולכן כדאי לבדוק מה הלאה.",
  }),
} satisfies Record<WorkKind, (...args: never[]) => RowCopy>;
