import { api } from "./client";

/**
 * Load EVERY row of a paginated list endpoint (for dropdowns/filters).
 *
 * Why this exists: list endpoints cap `page_size` (100 for campaigns, 200 for
 * publishers). Asking for one big page either gets rejected (422) or silently
 * returns only the first N rows, so dropdowns showed "All" with nothing to pick.
 * This reads page after page until a short page, and also stops if an endpoint
 * ignores `page` (returns the same rows again), so it is safe on unpaginated
 * endpoints too. Errors are NOT swallowed — the caller decides how to show them.
 */
export async function fetchAllPages<T>(
  path: string,
  idOf: (row: T) => string,
  params: Record<string, string | number | undefined> = {},
  pageSize = 100,
  maxPages = 50,
): Promise<T[]> {
  const seen = new Set<string>();
  const all: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const { data } = await api.get<T[]>(path, { ...params, page, page_size: pageSize });
    let added = 0;
    for (const row of data) {
      const id = idOf(row);
      if (!seen.has(id)) {
        seen.add(id);
        all.push(row);
        added++;
      }
    }
    if (data.length < pageSize || added === 0) break;
  }
  return all;
}
