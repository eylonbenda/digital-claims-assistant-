import { describe, expect, test } from "vitest";
import { isImportedClaim, planExistingClaim, type ExistingClaimInput } from "./existing";

const NOW = new Date("2026-12-21T10:00:00Z");
const OK: ExistingClaimInput = {
  client_name: "  דנה כהן ",
  client_phone: "050-1234567",
  claim_type: "third_party_report",
  insurer: "ayalon",
  recipient: " KalGimel@ayalon-ins.co.il ",
  sent_on: "2026-11-30",
  status: "sent",
  our_plate: "12-345-67",
  tp_plate: "8765432",
  event_date: "2026-11-02",
  insurer_claim_number: " 1105698 ",
  demand_amount: "12,450",
};

function plan(over: Partial<ExistingClaimInput> = {}) {
  const r = planExistingClaim({ ...OK, ...over }, "agent-1", NOW);
  if ("error" in r) throw new Error(r.error);
  return r;
}

describe("planExistingClaim", () => {
  test("a third-party claim comes in as sent to the at-fault insurer, with no client link sent", () => {
    const r = plan();
    expect(r.claim).toMatchObject({
      agent_id: "agent-1",
      client_name: "דנה כהן",
      client_phone: "050-1234567",
      claim_type: "third_party_report",
      status: "checklist_active",
      at_fault_insurer: "ayalon",
      fault: "third_party",
      handling_status: "sent",
      handling_status_changed_at: "2026-11-30T09:00:00.000Z",
      checklist_state: { submitted_to_tp_insurer: true },
      plate: "1234567",
      insurer_claim_number: "1105698",
      demand_amount: 12450,
    });
    expect(r.claim).not.toHaveProperty("policy_insurer");
    expect(r.claim).not.toHaveProperty("submitted_at");
    expect(r.thirdParty).toEqual({ plate: "8765432", insurer: "ayalon" });
  });

  test("the claim data feeds the subject line: our plate, theirs, the event date", () => {
    const fd = (plan().claim.summary_json as { form_data: Record<string, unknown> }).form_data;
    expect(fd).toEqual({
      claim_type: "third_party_report",
      fault: "third_party",
      vehicle: { plate: "1234567" },
      accident: { date: "2026-11-02" },
      third_parties: [{ vehicle_plate: "8765432", insurer: "ayalon" }],
      tp_claim_number: "1105698",
    });
    expect(isImportedClaim(plan().claim.summary_json)).toBe(true);
    expect(isImportedClaim({ collected: {} })).toBe(false);
  });

  test("the send is recorded on its own date, with the address reminders will go to", () => {
    const [sent, ...rest] = plan().events;
    expect(sent).toEqual({
      type: "submission_confirmed",
      created_at: "2026-11-30T09:00:00.000Z",
      payload_json: {
        recipient: "kalgimel@ayalon-ins.co.il",
        insurerKey: "ayalon",
        imported: true,
        note: "נשלח למבטחת לפני שהתיק נוסף לאופנטיק",
      },
    });
    expect(rest.map((e) => e.type)).toEqual(["claim_imported"]);
  });

  test("the weekly follow-up counts from the send, so an old claim is due now", () => {
    expect(plan().followUp).toEqual({
      key: "follow_up_tp_insurer",
      title: "מעקב תשובת המבטחת",
      due_at: "2026-12-07T09:00:00.000Z",
      track: "third_party_report",
    });
  });

  test("a later status gets its own event and a follow-up counted from today", () => {
    const r = plan({ status: "approved_awaiting_payment" });
    expect(r.claim.handling_status_changed_at).toBe(NOW.toISOString());
    expect(r.events.map((e) => e.type)).toEqual(["submission_confirmed", "handling_changed", "claim_imported"]);
    expect(r.events[1].payload_json).toEqual({ from: "sent", to: "approved_awaiting_payment" });
    expect(r.followUp?.title).toBe("לוודא שהתשלום התקבל");
    expect(r.followUp?.due_at).toBe(new Date(NOW.getTime() + 14 * 86_400_000).toISOString());
  });

  test("an own-policy claim goes to the client's insurer, with no third party", () => {
    const r = plan({ claim_type: "own_policy", tp_plate: "8765432" });
    expect(r.claim).toMatchObject({ policy_insurer: "ayalon", checklist_state: { submitted_to_insurer: true } });
    expect(r.claim).not.toHaveProperty("at_fault_insurer");
    expect(r.thirdParty).toBeNull();
    expect(r.followUp?.key).toBe("follow_up_insurer");
    const fd = (r.claim.summary_json as { form_data: Record<string, unknown> }).form_data;
    expect(fd).not.toHaveProperty("third_parties");
    expect(fd).not.toHaveProperty("tp_claim_number");
  });

  test("optional fields may be left empty", () => {
    const r = plan({ client_phone: "", our_plate: "", tp_plate: "", event_date: "", insurer_claim_number: "", demand_amount: "" });
    expect(r.claim).not.toHaveProperty("plate");
    expect(r.claim).not.toHaveProperty("insurer_claim_number");
    expect(r.claim).not.toHaveProperty("demand_amount");
    expect(r.claim.client_phone).toBeNull();
    expect(r.thirdParty).toEqual({ plate: null, insurer: "ayalon" });
  });

  test.each([
    [{ client_name: " " }, "חסר שם הלקוח"],
    [{ claim_type: "third_party_settlement" }, "יש לבחור סוג תביעה"],
    [{ insurer: "nobody" }, "יש לבחור את המבטחת"],
    [{ insurer: "toString" }, "יש לבחור את המבטחת"],
    [{ recipient: "not-an-email" }, "כתובת המייל של המבטחת אינה תקינה"],
    [{ sent_on: "2026-02-30" }, "יש למלא מתי נשלחה התביעה"],
    [{ sent_on: "30/11/2026" }, "יש למלא מתי נשלחה התביעה"],
    [{ sent_on: "2026-12-25" }, "תאריך השליחה עוד לא הגיע"],
    [{ sent_on: "2023-01-01" }, "התביעה נשלחה לפני יותר משלוש שנים"],
    [{ status: "paid" }, "יש לבחור איפה התביעה עומדת"],
    [{ event_date: "2026-12-01" }, "תאריך האירוע מאוחר מתאריך השליחה"],
    [{ demand_amount: "abc" }, "סכום הדרישה אינו תקין"],
  ])("refuses %j", (over, error) => {
    expect(planExistingClaim({ ...OK, ...over }, "agent-1", NOW)).toEqual({ error });
  });
});
