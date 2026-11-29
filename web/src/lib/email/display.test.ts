import { describe, expect, it } from "vitest";
import { displaySubject, insurerLabelForDomain, senderLabel, splitQuoted } from "./display";

const OWN = "שלום רב,\nלצורך המשך הטיפול נבקש להעביר צילום רישיון נהיגה.\nבברכה, מחלקת תביעות";

describe("splitQuoted", () => {
  const cases: [string, string][] = [
    ["From:", "From: OpenTik <x@in.opentik.co.il>\nSent: Monday\nSubject: תביעה"],
    ["מאת:", "מאת: OpenTik <x@in.opentik.co.il>\nנשלח: יום שני\nנושא: תביעה"],
    ["Original Message", "-----Original Message-----\nFrom: x"],
    ["Outlook separator", "________________________________\nFrom: x"],
    ["Gmail English", "On Mon, 3 Nov 2026 at 10:00, OpenTik <x@in.opentik.co.il> wrote:\n> שלום"],
    ["Gmail Hebrew", "בתאריך יום ב׳, 3 בנוב׳ 2026 ב-10:00 מאת OpenTik <x@in.opentik.co.il> כתב/ה:\n> שלום"],
    ["> quote run", "> שלום רב,\n> מצורפת תביעה"],
  ];
  for (const [name, quote] of cases) {
    it(`folds history starting at ${name}`, () => {
      const r = splitQuoted(`${OWN}\n\n${quote}`);
      expect(r.own).toBe(OWN);
      expect(r.quoted?.startsWith(quote.split("\n")[0])).toBe(true);
    });
  }

  it("handles CRLF bodies (Outlook)", () => {
    const r = splitQuoted(`${OWN}\r\n\r\nFrom: x\r\nSent: y`.replace(/\n/g, "\r\n").replace(/\r\r/g, "\r"));
    expect(r.own.replace(/\r/g, "")).toBe(OWN);
    expect(r.quoted).not.toBeNull();
  });

  it("keeps the whole body when there is no quote", () => {
    expect(splitQuoted(OWN)).toEqual({ own: OWN, quoted: null });
  });

  it("keeps the whole body when nothing precedes the quote (bare forward)", () => {
    const body = "From: dana@fnx.co.il\nSent: today\n\nנבקש להשלים";
    expect(splitQuoted(body)).toEqual({ own: body, quoted: null });
  });

  it("does not cut at a From: inside a sentence", () => {
    const body = "מצורף מכתב, ראה סעיף From: בטופס";
    expect(splitQuoted(body)).toEqual({ own: body, quoted: null });
  });

  it("returns empty for no body", () => {
    expect(splitQuoted(null)).toEqual({ own: "", quoted: null });
  });
});

describe("senderLabel", () => {
  const none = { claimInsurerLabel: null, outboundRecipients: [] };

  it("names the insurer by its mail domain", () => {
    expect(senderLabel("tviot-r@clal-ins.co.il", none)).toBe("כלל");
  });

  it("counts a subdomain of the insurer's domain", () => {
    expect(senderLabel("x@claims.migdal.co.il", none)).toBe("מגדל");
  });

  it("names the claim's insurer when we sent to that address", () => {
    expect(
      senderLabel("Desk <Desk@unknown-ins.co.il>", { claimInsurerLabel: "הראל", outboundRecipients: ["desk@unknown-ins.co.il"] }),
    ).toBe("הראל");
  });

  it("falls back to the address", () => {
    expect(senderLabel("someone@gmail.com", none)).toBe("someone@gmail.com");
  });

  it("insurerLabelForDomain is null for an unknown domain", () => {
    expect(insurerLabelForDomain("a@b.co")).toBeNull();
    expect(insurerLabelForDomain("a@migdal.co.il")).toBe("מגדל");
  });
});

describe("displaySubject", () => {
  it("drops reply/forward prefixes and the trailing claim id", () => {
    expect(displaySubject("RE: FW: תביעת נזקי רכוש — אירוע מיום 02/11/2026 — 6e7e3dc4")).toBe("תביעת נזקי רכוש — אירוע מיום 02/11/2026");
    expect(displaySubject("השב: תביעה — 6E7E3DC4")).toBe("תביעה");
  });

  it("leaves an ordinary subject alone", () => {
    expect(displaySubject("פנייתך התקבלה")).toBe("פנייתך התקבלה");
    expect(displaySubject("")).toBe("");
  });
});

describe("splitQuoted — review fixes", () => {
  it("does not cut at a formal letter header (לכבוד / מאת / הנדון)", () => {
    const body = ["לכבוד: מוסך הדר", "מאת: מחלקת תביעות רכוש", "הנדון: תביעה 12-345-67", "", "נבקש להשלים צילום רישיון נהיגה."].join("\n");
    expect(splitQuoted(body)).toEqual({ own: body, quoted: null });
  });

  it("still cuts at an Outlook header block in Hebrew", () => {
    const r = splitQuoted(["נבקש רישיון.", "", "מאת: OpenTik <x@y.co.il>", "נשלח: יום ב", "אל: tviot@clal-ins.co.il", "נושא: תביעה"].join("\n"));
    expect(r.own).toBe("נבקש רישיון.");
    expect(r.quoted?.startsWith("מאת:")).toBe(true);
  });

  it("a single > line inside the insurer's own text is not a quote", () => {
    const body = ["סכום הנזק:", "> 5,000 ש\"ח לפי שמאי", "נבקש חשבונית."].join("\n");
    expect(splitQuoted(body)).toEqual({ own: body, quoted: null });
  });

  it("matches an attribution line that starts with bidi control marks", () => {
    const r = splitQuoted(
      ["נבקש רישיון.", "", "‫בתאריך יום ב׳, 3 בנוב׳ 2026 ב-10:00 מאת OpenTik <x@in.opentik.co.il>:‬", "> שלום"].join("\n"),
    );
    expect(r.own).toBe("נבקש רישיון.");
  });
});
