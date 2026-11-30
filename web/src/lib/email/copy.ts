// Every user-visible string of the email feature.
export const EMAIL_COPY = {
  inboxTitle: "דואר נכנס",
  inboxSubtitle: "מיילים שהגיעו ולא שויכו לתיק. שיוך לתיק מעביר את המייל להתכתבות של אותו תיק.",
  inboxEmpty: "כל המיילים משויכים לתיקים.",
  assign: "שיוך לתיק",
  assignSearch: "חיפוש לפי שם לקוח או לוחית",
  assignNoResults: "לא נמצא תיק מתאים",
  assignFailed: "השיוך נכשל — נסו שוב",
  unassign: "ביטול שיוך",
  unassignConfirm: "להחזיר את המייל לדואר הנכנס?",
  unassignYes: "כן, להחזיר",
  unassignNo: "ביטול",
  unassignFailed: "ביטול השיוך נכשל — נסו שוב",
  unassignGone: "המייל כבר לא משויך לתיק הזה",
  unassignStatusSet: "לא ניתן לבטל שיוך של מייל שסטטוס התיק עודכן לפיו",
  correspondenceTitle: "התכתבות",
  attachmentsDropped: "הקבצים המצורפים גדולים מדי ולא נשמרו",
  noBody: "אין תוכן טקסט במייל",
  noSubject: "(ללא נושא)",
  showMore: "הצגת המייל המלא",
  sentByUs: "נשלח מהמערכת",
  to: "אל",
  deliveryFailed: "המייל חזר — לא נמסר",
  newEmailBadge: "מייל חדש",
  linkUnavailable: "קישור לא זמין",
  actionsLabel: "עדכון סטטוס לפי המייל:",
  actionNone: "אין שינוי בסטטוס",
  actionFailed: "העדכון נכשל — נסו שוב",
  handledAs: "עודכן לפי המייל:",
  handledNone: "סומן: אין שינוי בסטטוס",
  handledReplied: "נענה",
  evidenceFromEmail: "מהמייל",
  evidenceOther: "קובץ אחר",

  // Claim timeline (spec 2026-11-28-email-timeline).
  timelineWith: (insurer: string) => `התכתבות עם ${insurer}`,
  pendingCount: (n: number) => (n === 1 ? "1 ממתין לטיפול" : `${n} ממתינים לטיפול`),
  pendingBadge: "ממתין לטיפול",
  sentTo: (insurer: string) => `שלחנו ל${insurer}`,
  copyTo: "עותק ל:",
  forward: {
    sent: "הועתק לתיבת העסק",
    already_has_it: "הגיע ישירות גם לתיבת העסק",
    no_mailbox: "לא הועתק — לא הוגדרה תיבת עסק בהגדרות",
    failed: "ההעתקה לתיבת העסק נכשלה — המייל נמצא רק כאן",
  },
  statusPrefix: "סטטוס:",
  autoReply: "הודעה אוטומטית",
  fromBusiness: "נשלח מתיבת העסק",
  autoUpdateAnyway: "לעדכן סטטוס בכל זאת",
  showQuoted: "הצגת ההודעה המקורית",
  showEarlier: (n: number) => `הצגת ${n} פריטים קודמים`,
  gapDays: (d: number) => `${d} ימים`,
  waitingDays: (d: number) => `ממתינים ${d} ימים לתשובה`,
  attachmentsCount: (n: number) => (n === 1 ? "קובץ מצורף אחד" : `${n} קבצים מצורפים`),
  showFooter: "הצגת הערת הסודיות",
  inlineImages: (n: number) => (n === 1 ? "תמונה מגוף המייל (לוגו / חתימה)" : `${n} תמונות מגוף המייל (לוגו / חתימה)`),
  showSent: "הצגת המייל שנשלח",

  recipientNotOnClaim: "אפשר לשלוח רק לכתובת שכבר מופיעה בתיק",
  emptyBody: "יש לכתוב את תוכן ההודעה",
  notSentYet: "אפשר לשלוח מיילים מהתיק רק אחרי שהתביעה נשלחה למבטחת",
  documentNotOnClaim: "אחד הקבצים שנבחרו לא שייך לתיק",
  duplicateSend:"ייתכן שהמייל כבר נשלח — רעננו את הדף ובדקו בהתכתבות לפני שליחה נוספת",

  sendButton: "שליחה למבטחת",
  confirmTitle: "לשלוח את התיק למבטחת?",
  confirmTo: "אל",
  confirmCc: "העתק",
  confirmFrom: "מאת",
  confirmSubject: "נושא",
  confirmAttachments: "קבצים מצורפים",
  confirmNoCc: "לא הוגדרה כתובת להעתק",
  confirmYes: "שליחה",
  confirmNo: "ביטול",
  sending: "שולח…",
  sentDone: "התיק נשלח למבטחת",
  sendFailed: "השליחה נכשלה — המייל לא נשלח. נסו שוב",
  sentNotRecorded: "המייל נשלח, אך הסימון בתיק נכשל — סמנו כנשלח תחת ״שליחה ידנית״",
  attachmentMissing: "אחד הקבצים לא נמצא באחסון — המייל לא נשלח",
  manualTitle: "שליחה ידנית",

  setupTitle: "מייל",
  setupHint: "שליחה למבטחות מתוך המערכת, וקבלת התשובות שלהן לתיק.",
  setupAddress: "כתובת המערכת של העסק",
  setupAddressHint: "מכתובת זו נשלחים המיילים למבטחות, ואליה מגיעות התשובות.",
  setupMailbox: "תיבת התביעות של העסק",
  setupMailboxHint: "מקבלת העתק של כל מייל שנשלח למבטחת ושל כל מייל שמתקבל.",
  setupSave: "שמירה",
  setupSaved: "נשמר",
  setupSaveFailed: "השמירה נכשלה — נסו שוב",
  setupLast: "מייל אחרון שהתקבל",
  setupNoMail: "עדיין לא התקבל מייל",
  setupCopy: "העתקה",
  setupCopied: "הועתק",
  setupForwardTitle: "העברת מיילים ממבטחות שמגיעים ישירות לתיבה שלכם (Microsoft 365)",
  setupSteps: [
    "אנחנו מגדירים לעסק את כתובת המערכת ומאשרים איתכם את תיבת התביעות.",
    "מנהל ה-365 שלכם מאפשר העברה אוטומטית חיצונית לתיבת התביעות (מדיניות דואר יוצא מותאמת, למשתמש הזה בלבד).",
    "בתיבת התביעות יוצרים כלל דואר נכנס: כתובת השולח כוללת אחד מהדומיינים של המבטחות ← ״ניתוב מחדש״ (Redirect) לכתובת המערכת.",
    "בדיקה: מייל מכתובת שבכלל אמור להופיע כאן. אם לא הגיע, חפשו הודעת אי-מסירה עם הקוד 5.7.520 — היא אומרת ששלב 2 עוד לא בתוקף.",
  ],
  setupDomains: "דומיינים של מבטחות לכלל",
  setupDomainsEmpty: "רשימת הדומיינים תתווסף",
} as const;

const DAY_MS = 86_400_000;

/** "היום 14:05" / "אתמול 09:30" / "12.11.2026" — Israel time. */
export function emailTime(iso: string, now: Date): string {
  const tz = "Asia/Jerusalem";
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat("he-IL", { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(at);
  if (day(at) === day(now)) return `היום ${time}`;
  if (day(at) === day(new Date(now.getTime() - DAY_MS))) return `אתמול ${time}`;
  return new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "numeric", year: "numeric", timeZone: tz }).format(at);
}
