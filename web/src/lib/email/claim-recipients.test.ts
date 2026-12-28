import { describe, expect, test } from "vitest";
import { claimRecipients } from "./claim-recipients";

const out = (to: string, at: string, delivery_failed = false) => ({
  direction: "outbound" as const, kind: "business" as const, from_addr: "garage@mail.example",
  reply_to: null, to_addrs: [to], received_at: at, delivery_failed,
});
const confirmed = (at: string, recipient?: string) => ({
  type: "submission_confirmed", created_at: at, payload_json: { recipient },
});

describe("claimRecipients", () => {
  test("confirmed oldest first; default is the newest delivered outbound address", () => {
    const r = claimRecipients(
      [out("A@x.example", "2026-01-02"), out("b@x.example", "2026-01-03", true)],
      [confirmed("2026-01-05", "New@x.example"), confirmed("2026-01-01", "old@x.example"), { type: "handling_changed", created_at: "2026-01-06", payload_json: { recipient: "no@x.example" } }],
    );
    expect(r.confirmed).toEqual(["old@x.example", "New@x.example"]);
    expect(r.allowed).toEqual(["a@x.example", "b@x.example", "old@x.example", "new@x.example"]);
    expect(r.defaultRecipient).toBe("a@x.example");
  });

  test("else the newest confirmed recipient, else none", () => {
    expect(claimRecipients([], [confirmed("2026-01-01", "Old@x.example")]).defaultRecipient).toBe("old@x.example");
    expect(claimRecipients([], [confirmed("2026-01-01")])).toEqual({ confirmed: [], allowed: [], defaultRecipient: null });
  });
});
