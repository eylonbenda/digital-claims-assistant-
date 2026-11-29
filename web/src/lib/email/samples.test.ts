// Real insurer mail from the pilot (2026-11-24..26), anonymised: names, plates,
// reference numbers and our alias are fake. Kept to pin splitQuoted, senderLabel
// and displaySubject against what insurers actually send.
import { describe, expect, it } from "vitest";
import { displaySubject, inlineImageNames, senderLabel, splitFooter, splitQuoted } from "./display";

const none = { claimInsurerLabel: null, outboundRecipients: [] };

// שלמה — an acknowledgement days after the send (not a timing auto-ack), with the
// insurer's legal disclaimer and a mail-gateway footer. No quoted history.
const SHLOMO_ACK = `שלום רב,
פנייתך מס' 1234567  התקבלה והועברה להמשך טיפול המחלקה המתאימה.
ח ד ש ! פתיחת תביעה דיגיטלית לסוכני שלמה ביטוח בפורטל הסוכנים
https://agents.shlomo-bit.co.il/AgentPortal/#/login
ממלאים בקצרה את הפרטים, מקבלים מס תביעה למעקב ומקבלים טופס סיכום
לשירותך,
שלמה ביטוח
[cid:image.png@f6245099df7b34904b2d607.f6245099d]


הודעה זו נשלחה באמצעות מערכת הדואר האלקטרוני של ש. שלמה חברה לביטוח בע"מ. כל מידע הכלול בהודעה זו ובצרופותיה, הינו סודי.

This message was sent by S. Shlomo Insurance Company Ltd. Mail Systems.

----
For more information on MetaDefender Email Gateway Security, please visit https://www.opswat.com/solutions/email-security`;

// ווישור — a real answer, Outlook-quoted with a Hebrew header block whose sender
// is in square brackets.
const WESURE_OWN = `שלום רב,

רכב מספר -11111111  מבוטח בביטוח חובה בלבד,

יש לפנות לשלמה על מנת לתבוע על מקרה זה.




בברכה,
ישראל ישראלי

צוות תביעות, weSure

מוקד לקוחות: 6835*

דואר אלקטרוני: claims@we-sure.co.il<mailto:service@we-sure.co.il>`;
const WESURE_REPLY = `${WESURE_OWN}

[cid:48c264ce-5062-42b8-812f-efabdbd55250]





מאת: [garage-test@in.opentik.co.il]
נשלח: 11/24/2026, 12:00:08 PM
אל: weSure Claims[claims@we-sure.co.il]
נושא: תביעת נזקי רכוש — אירוע מיום 04/11/2026 — מבוטחכם 11111111 — נפגע 2222222 — c48f6d31

9 attachment/s violated your organization's security policy and were disarmed-and-reconstructed by MetaDefender Email Gateway Security.

שלום רב,

בהמשך לאירוע מיום 04/11/2026 בו היה מעורב רכב מבוטחכם 11111111, מצורפת דרישתנו לפיצוי.

בברכה,
מוסך לדוגמה`;

// ווישור — its autoresponder, a list of self-service links. No quoted history.
const WESURE_AUTO = `שלום רב,

תודה על פנייתך.
נציג שירות יטפל בפנייתך בהקדם האפשרי, ובינתיים באפשרותך לבצע, בין היתר, את הפעולות הבאות באתר האינטרנט שלנו:
1. לברר מיהם ספקי השירות שלך<https://we-sure.co.il/fetch-service-providers/> (ככל שנדרש שירותי דרך וגרירה, לדוגמה)
2. צפייה ברשימת מוסכי ההסדר<https://we-sure.co.il/service-type/garage/>
3. צפייה ברשימת שמאי החוץ
<https://we-sure.co.il/service-type/appraisers/>4. בדיקת קיום פוליסת ביטוח רכב רכוש

בברכה,

צוות תביעות weSure`;

describe("real insurer mail — splitQuoted", () => {
  it("ווישור's answer keeps only their text; our original goes behind the fold", () => {
    const r = splitQuoted(WESURE_REPLY);
    expect(r.own).toBe(WESURE_OWN);
    expect(r.quoted?.startsWith("מאת: [garage-test@in.opentik.co.il]")).toBe(true);
  });

  it("an acknowledgement with no quote is shown whole, minus inline-image placeholders", () => {
    const r = splitQuoted(SHLOMO_ACK);
    expect(r.quoted).toBeNull();
    expect(r.own).toContain("התקבלה והועברה להמשך טיפול");
    expect(r.own).not.toContain("[cid:");
  });

  it("an autoresponder's numbered list is not mistaken for a quote", () => {
    expect(splitQuoted(WESURE_AUTO)).toEqual({ own: WESURE_AUTO, quoted: null });
  });
});

describe("real insurer mail — footer and inline images", () => {
  it("folds שלמה's confidentiality notice and the gateway stamp, keeps the message", () => {
    const { own, footer } = splitFooter(splitQuoted(SHLOMO_ACK).own);
    expect(own.endsWith("שלמה ביטוח")).toBe(true);
    expect(footer?.startsWith("הודעה זו נשלחה באמצעות")).toBe(true);
    expect(footer).toContain("MetaDefender");
  });

  it("leaves a message with no disclaimer alone", () => {
    expect(splitFooter(WESURE_OWN)).toEqual({ own: WESURE_OWN, footer: null });
    expect(splitFooter(WESURE_AUTO)).toEqual({ own: WESURE_AUTO, footer: null });
  });

  it("never folds a short sentence that mentions confidentiality, nor a first paragraph", () => {
    const short = ["שלום רב,", "", "המידע ישמר בסודיות.", "", "נא לשלוח רישיון רכב."].join("\n");
    expect(splitFooter(short).footer).toBeNull();
    const only = "הודעה זו והמידע הכלול בה סודיים ומיועדים לנמען בלבד. ".repeat(4).trim();
    expect(splitFooter(only).footer).toBeNull();
  });

  it("names the inline images the body embeds", () => {
    expect([...inlineImageNames(SHLOMO_ACK)]).toEqual(["image.png"]);
    expect([...inlineImageNames(WESURE_REPLY)]).toEqual(["48c264ce-5062-42b8-812f-efabdbd55250"]);
    expect(inlineImageNames(null).size).toBe(0);
  });
});

describe("real insurer mail — sender and subject", () => {
  it("names both insurers by their mail domain", () => {
    expect(senderLabel("claims@we-sure.co.il", none)).toBe("ווישור");
    expect(senderLabel("hesder@shlomo-bit.co.il", none)).toBe("שלמה");
  });

  it("drops our claim id even when the insurer appends its own reference after it", () => {
    expect(
      displaySubject("שלמה ביטוח - מספר פניה 1234567  :  [זהירות מייל חיצוני] : הודעה על תאונה — פוליסה — אירוע מיום 24/11/2026 — רכב 11111111 — d0b49dc3 CRM:0000000000000"),
    ).toBe("שלמה ביטוח - מספר פניה 1234567  :  [זהירות מייל חיצוני] : הודעה על תאונה — פוליסה — אירוע מיום 24/11/2026 — רכב 11111111 CRM:0000000000000");
    expect(displaySubject("RE: תביעת נזקי רכוש — אירוע מיום 04/11/2026 — מבוטחכם 11111111 — נפגע 2222222 — c48f6d31")).toBe(
      "תביעת נזקי רכוש — אירוע מיום 04/11/2026 — מבוטחכם 11111111 — נפגע 2222222",
    );
  });

  it("never strips an 8-digit plate that happens to follow a dash", () => {
    expect(displaySubject("תביעה — 12345678")).toBe("תביעה — 12345678");
  });
});
