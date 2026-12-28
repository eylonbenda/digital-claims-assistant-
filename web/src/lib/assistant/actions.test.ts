import { describe, expect, it } from "vitest";
import { KIND_ORDER, PARTY_OF, parseAction, touchesFor } from "./actions";

const ev = (kind: string, party: string, how: string, claim_id = "c1") =>
  ({ claim_id, created_at: "2026-12-20T10:00:00Z", payload_json: { kind, party, how } });

describe("touchesFor", () => {
  it("handled is a touch for its party only", () => {
    const e = [ev("insurer_silent", "insurer", "handled")];
    expect(touchesFor(e, "c1", "insurer")).toEqual(["2026-12-20T10:00:00Z"]);
    expect(touchesFor(e, "c1", "client")).toEqual([]);
    expect(touchesFor(e, "c2", "insurer")).toEqual([]);
  });

  it("sent is a touch only for the appraiser", () => {
    expect(touchesFor([ev("client_silent", "client", "sent")], "c1", "client")).toEqual([]);
    expect(touchesFor([ev("appraiser_silent", "appraiser", "sent")], "c1", "appraiser")).toHaveLength(1);
  });

  it("ignores a malformed payload", () => {
    const bad = [null, "handled", { party: "client" }, { party: "client", how: "skipped" }].map(
      (payload_json) => ({ claim_id: "c1", created_at: "2026-12-20T10:00:00Z", payload_json }),
    );
    expect(touchesFor(bad, "c1", "client")).toEqual([]);
  });
});

describe("parseAction", () => {
  it("refuses unknown kinds and hows, and kinds that are not hers to clear", () => {
    expect(parseAction({ kind: "client_call", how: "handled" })).toEqual({ kind: "client_call", how: "handled" });
    for (const b of [null, {}, { kind: "task", how: "handled" }, { kind: "client_call", how: "skipped" }, { kind: "toString", how: "sent" }]) {
      expect(parseAction(b)).toBeNull();
    }
  });
});

describe("constants", () => {
  it("lists work kinds by priority and maps each action to its party", () => {
    expect(KIND_ORDER).toEqual([
      "insurer_email", "docs_requested", "rejected", "ready_to_send", "classify",
      "insurer_silent", "client_call", "client_silent", "appraiser_silent", "task", "no_update",
    ]);
    expect(PARTY_OF).toEqual({
      insurer_silent: "insurer", client_call: "client", client_silent: "client",
      appraiser_silent: "appraiser", no_update: "us",
    });
  });
});
