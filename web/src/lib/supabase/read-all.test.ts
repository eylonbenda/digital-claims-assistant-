import { describe, expect, it } from "vitest";
import { readAll } from "./read-all";

// A source that answers like PostgREST: inclusive ranges over `total` rows.
function source(total: number, failOnCall = 0) {
  const ranges: [number, number][] = [];
  const page = async (from: number, to: number) => {
    ranges.push([from, to]);
    if (ranges.length === failOnCall) return { data: null, error: { message: "boom" } };
    const length = Math.max(0, Math.min(to + 1, total) - from);
    return { data: Array.from({ length }, (_, i) => from + i), error: null };
  };
  return { page, ranges };
}

describe("readAll", () => {
  it("pages until a short page", async () => {
    const s = source(2500);
    const rows = await readAll(s.page);
    expect(rows).toHaveLength(2500);
    expect(rows[2499]).toBe(2499);
    expect(s.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("asks once more after an exactly full page", async () => {
    const s = source(1000);
    expect(await readAll(s.page)).toHaveLength(1000);
    expect(s.ranges).toHaveLength(2);
  });

  it("throws the error of any page rather than returning part of the rows", async () => {
    await expect(readAll(source(2500, 2).page)).rejects.toThrow("boom");
  });
});
