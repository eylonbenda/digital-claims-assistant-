import { ACTIVITY_WINDOW_DAYS, STUCK_DAYS } from "./monthly";

// Hebrew lines of the owner's monthly report (/dashboard/overview/report).
export const REPORT_COPY = {
  tabNow: "מצב עכשיו",
  tabMonthly: "דוח חודשי",
  title: "דוח חודשי לבעלים",
  subtitle: "מה נכנס למוסך דרך התביעות, כמה זמן לוקח כל שלב ומה תקוע. בלי סכומים.",
  untilToday: "עד היום",
  prevMonth: "החודש הקודם",
  nextMonth: "החודש הבא",

  workTitle: "עבודה שנכנסה",
  workHint: "מול החודש הקודם.",
  carsIn: "רכבים שנכנסו למוסך",
  carsInHint: "לפי הסימון \"רכב נכנס למוסך\" בתיק.",
  sentWithoutCarIn: (n: number) =>
    n === 1
      ? "תיק אחד נשלח החודש בלי סימון כניסת רכב, ולכן לא נספר כאן"
      : `${n} תיקים נשלחו החודש בלי סימון כניסת רכב, ולכן לא נספרו כאן`,
  opened: "תביעות שנפתחו",

  timesTitle: "כמה זמן לוקח",
  timesHint: "חציון בימים, לפי מה שהסתיים באותו חודש. מוצג רק כשיש לפחות 3 תיקים.",
  toRequest: "מפתיחת התיק עד שליחה או בקשת אישור",
  toApproval: "מבקשת האישור עד שהמבטחת אישרה",
  carInToClose: "מכניסת הרכב עד תשלום או סגירה",

  stuckTitle: "תיקים תקועים",
  stuckHint: `תיקים פתוחים שלא זזו יותר מ-${STUCK_DAYS} ימים, נכון להיום.`,
  stuckNone: `אין כרגע תיקים פתוחים שעומדים יותר מ-${STUCK_DAYS} ימים.`,
  stuckPastMonth: "הרשימה מוצגת רק לחודש הנוכחי, כי היא מתארת את המצב היום.",
  stuckMore: (n: number) => `ועוד ${n} תיקים`,
  beyondWindow: `מעל ${ACTIVITY_WINDOW_DAYS} יום`,

  selfTitle: "לקוחות שהשלימו לבד",
  selfHint: "מתוך התיקים שנפתחו באותו חודש, כמה לקוחות סיימו למלא את הפרטים בקישור.",
  selfNone: "לא נפתחו תיקים בחודש הזה.",

  notEnough: "אין מספיק נתונים",
  previous: (v: string) => `חודש קודם: ${v}`,
  days: (n: number) => (n === 0 ? "פחות מיום" : n === 1 ? "יום אחד" : `${n} ימים`),
  cases: (n: number) => (n === 1 ? "תיק אחד" : `${n} תיקים`),
  of: (a: number, b: number) => `${a} מתוך ${b}`,
} as const;
