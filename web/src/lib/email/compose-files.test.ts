import { describe, expect, it } from "vitest";
import { mergeUploaded, sendCutoff, splitBySend, type ComposeDocument } from "./compose-files";

const doc = (id: string, uploadedAt: string): ComposeDocument => ({ id, label: id, uploadedAt });
const CUT = "2026-11-26T10:00:00Z";

describe("splitBySend", () => {
  it("after the cutoff → since; at or before → sent", () => {
    const docs = [doc("a", "2026-11-25T10:00:00Z"), doc("b", CUT), doc("c", "2026-11-30T08:00:00Z")];
    const { since, sent } = splitBySend(docs, CUT);
    expect(since.map((d) => d.id)).toEqual(["c"]);
    expect(sent.map((d) => d.id)).toEqual(["a", "b"]);
  });

  it("no cutoff → everything in since", () => {
    const docs = [doc("a", "2026-11-25T10:00:00Z")];
    expect(splitBySend(docs, null)).toEqual({ since: docs, sent: [] });
  });
});

describe("sendCutoff", () => {
  it("the latest of several confirmed sends", () => {
    expect(sendCutoff(["2026-11-20T10:00:00Z", "2026-11-26T10:00:00Z", "2026-11-22T10:00:00Z"], null)).toBe(
      "2026-11-26T10:00:00Z",
    );
  });
  it("falls back to submittedAt", () => {
    expect(sendCutoff([], "2026-11-21T10:00:00Z")).toBe("2026-11-21T10:00:00Z");
  });
  it("null when neither exists", () => {
    expect(sendCutoff([], null)).toBeNull();
  });
});

describe("mergeUploaded", () => {
  const server = [doc("s1", "2026-11-25T10:00:00Z")];
  const local = doc("n1", "2026-11-30T10:00:00Z");

  it("keeps a just-uploaded doc the server hasn't listed yet", () => {
    expect(mergeUploaded(server, [local], new Set(["s1"]), new Set(["s1"])).map((d) => d.id)).toEqual(["n1", "s1"]);
  });

  it("keeps it once the server lists it as active, without a duplicate", () => {
    const both = [...server, { ...local, label: "server label" }];
    const out = mergeUploaded(both, [local], new Set(["s1", "n1"]), new Set(["s1", "n1"]));
    expect(out.map((d) => d.id)).toEqual(["n1", "s1"]);
  });

  it("drops it when the server has loaded it as replaced", () => {
    // The server knows n1 (it was loaded) but it is not active any more.
    expect(mergeUploaded(server, [local], new Set(["s1"]), new Set(["s1", "n1"])).map((d) => d.id)).toEqual(["s1"]);
  });
});
