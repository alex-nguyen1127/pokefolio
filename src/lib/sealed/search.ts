/** Sealed product search state as it appears in page addresses and API queries. */
import {
  CARDS_PATH, isSort, parseSearch, searchQuery, type CardSearchState, type SearchParamsSource, type Sort,
} from "../cards/search";

/** Sealed products have no card number, so that sort is not one of theirs. */
export type SealedSearchState = { q: string; set: string; type: string; page: number; sort?: Exclude<Sort, "number"> };

const sorted = (query: string, sort: Sort | undefined) =>
  [query, sort ? `sort=${sort}` : ""].filter(Boolean).join("&");

export const SEALED_PATH = "/dashboard/sealed";

export function parseSealedSearch(source: SearchParamsSource): SealedSearchState {
  const read = (name: string): string => {
    if (typeof (source as { get?: unknown }).get === "function") {
      return (source as { get(name: string): string | null }).get(name) ?? "";
    }
    const value = (source as Record<string, string | string[] | undefined>)[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  // The same cleaning and limits as for cards; a set here can be a longer "name:..." ID.
  const { q, page } = parseSearch({ q: read("q"), page: read("page") });
  const set = read("set").normalize("NFC").replace(/[\p{C}\p{Z}%#\\]+/gu, " ").trim();
  const sort = read("sort");
  return {
    q, page, set: [...set].slice(0, 260).join(""), type: parseSearch({ q: read("type") }).q.slice(0, 20),
    ...(isSort(sort) && sort !== "number" ? { sort } : {}),
  };
}

/** The API query, which is also the address's own part, without the sort. */
export function sealedQuery(state: SealedSearchState): string {
  const query = new URLSearchParams();
  for (const name of ["q", "set", "type"] as const) if (state[name]) query.set(name, state[name]);
  if (state.page > 1) query.set("page", String(state.page));
  return query.toString();
}

export function sealedSearchPath(state: SealedSearchState): string {
  const query = sorted(sealedQuery(state), state.sort);
  return `${CARDS_PATH}?kind=sealed${query ? `&${query}` : ""}`;
}

/** The product address carries the search, so the way back is always rebuilt. */
export function sealedProductPath(id: string, state?: SealedSearchState): string {
  const query = state ? sorted(sealedQuery(state), state.sort) : "";
  return `${SEALED_PATH}/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
}

/** A product opened from the list of cards and products, which the way back returns to. */
export function listProductPath(id: string, state: CardSearchState): string {
  const query = sorted(searchQuery(state), state.sort);
  return `${SEALED_PATH}/${encodeURIComponent(id)}?from=all${query ? `&${query}` : ""}`;
}

export function isProductId(id: string): boolean {
  return /^[A-Za-z0-9_.-]{1,50}$/.test(id) && !["filters", ".", ".."].includes(id);
}
