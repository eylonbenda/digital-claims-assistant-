// PostgREST returns at most this many rows per request, silently; reads that can
// outgrow it page through.
const PAGE = 1000;

/** All rows of a ranged read. Order the query by something stable, or pages can overlap. */
export async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    // Part of the rows is worse than none: the caller decides what failure means.
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}
