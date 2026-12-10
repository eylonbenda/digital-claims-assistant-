import { describe, expect, it } from "vitest";
import { claimByPlateAndInsurer, insurerDomainsOf, platesIn, sentDomains, type PlateClaim } from "./plate-match";

const A = "72507bd4-61bf-412b-a740-f81e204f5e1d";
const B = "de65b0ec-33db-41f2-9251-b55f0e050ebb";
const C = "a9f45ede-17b9-4b40-864c-080f96f29e90";

// The real first messages that landed in the inbox on 2026-12-09 (bodies cut down).
const HACHSHARA = {
  from: "tviotmoked2@hcsra.co.il",
  subject: "נפתחה תביעה 7426000030052",
  text: "שלום רב, בחברתנו נפתחה תביעה. מספר רישוי:294-24-804. תאריך אירוע: 06/12/2026",
};
const WESURE = {
  from: "WeSure Claims <claims@we-sure.co.il>",
  subject: "RE: תגובה על פנייתך",
  text: "שלום רב, מס' תביעה -AI00125398000100 נפתח תיק לשמאי.\n> נושא: רכב 82674403 — שמאי",
};

const claims: PlateClaim[] = [
  { claimId: A, plates: ["29424804"], domains: ["hcsra.co.il"] },
  { claimId: B, plates: ["82674403", null], domains: ["we-sure.co.il"] },
  { claimId: C, plates: ["1234567"], domains: ["shlomo-bit.co.il"] },
];

describe("platesIn", () => {
  it("reads 7–8 digit plates, with or without dashes", () => {
    expect(platesIn(["מספר רישוי:294-24-804", "רכב 82674403", "12-345-67"]).sort()).toEqual(
      ["1234567", "29424804", "82674403"].sort(),
    );
  });

  it("skips insurer numbers, phones, dates and numbers glued to letters", () => {
    expect(
      platesIn([
        "נפתחה תביעה 7426000030052",
        "AI00125398000100",
        "טלפון 050-1234567",
        "03-1234567",
        "2026-12-06 · 06-12-2026",
        "CRM:0494000011926",
      ]),
    ).toEqual([]);
  });

  it("ignores empty input", () => {
    expect(platesIn([null, undefined, ""])).toEqual([]);
  });
});

describe("claimByPlateAndInsurer", () => {
  it("files the insurer's first message by plate + sender domain", () => {
    expect(claimByPlateAndInsurer(HACHSHARA.from, [HACHSHARA.subject, HACHSHARA.text], claims)).toBe(A);
    expect(claimByPlateAndInsurer(WESURE.from, [WESURE.subject, WESURE.text], claims)).toBe(B);
  });

  it("needs the insurer to match: the right plate from another insurer is not trusted", () => {
    expect(claimByPlateAndInsurer("x@we-sure.co.il", ["רכב 294-24-804"], claims)).toBeNull();
  });

  it("accepts a subdomain of the claim's insurer domain", () => {
    expect(claimByPlateAndInsurer("bot@mail.hcsra.co.il", ["294-24-804"], claims)).toBe(A);
  });

  it("leaves it for the clerk when two open claims fit", () => {
    const two = [...claims, { claimId: "ffffffff-0000-0000-0000-000000000000", plates: ["29424804"], domains: ["hcsra.co.il"] }];
    expect(claimByPlateAndInsurer(HACHSHARA.from, [HACHSHARA.text], two)).toBeNull();
  });

  it("does nothing without a plate, or from a public mail service", () => {
    expect(claimByPlateAndInsurer(HACHSHARA.from, ["הזמנת שמאות"], claims)).toBeNull();
    const gmail = [{ claimId: A, plates: ["29424804"], domains: ["gmail.com"] }];
    expect(claimByPlateAndInsurer("someone@gmail.com", ["294-24-804"], gmail)).toBeNull();
  });

  it("compares plates as digits", () => {
    const dashed = [{ claimId: A, plates: ["294-24-804"], domains: ["hcsra.co.il"] }];
    expect(claimByPlateAndInsurer(HACHSHARA.from, ["29424804"], dashed)).toBe(A);
  });
});

describe("insurerDomainsOf / sentDomains", () => {
  it("maps directory keys and Hebrew labels to their mail domains", () => {
    expect(insurerDomainsOf(["hachshara", "ווישור", null, "לא ידוע"]).sort()).toEqual(["hcsra.co.il", "we-sure.co.il"]);
  });

  it("keeps the domains a claim was sent to, minus public mail and the excluded ones", () => {
    expect(
      sentDomains(["Hesder2 <hesder2@hcsra.co.il>", "client@gmail.com", "x@m-sagi.net"], ["m-sagi.net"]),
    ).toEqual(["hcsra.co.il"]);
  });
});
