/** Card search state as it appears in page addresses and API queries. */
export type CardSearchState = {
  q: string; set: string; rarity: string; category: string; type: string; page: number;
  /** "card" shows cards only. Left out for the page showing cards and sealed products. */
  kind?: "card";
};

export const CARDS_PATH = "/dashboard/cards";
export const MAX_PAGE = 10_000;
export const EMPTY_SEARCH: CardSearchState = { q: "", set: "", rarity: "", category: "", type: "", page: 1 };
const LIMITS = { q: 100, set: 50, rarity: 100, category: 20, type: 20 } as const;
type TextField = keyof typeof LIMITS;

/**
 * safeReturnPath() refuses control characters, "%", "#" and "\", so they are
 * dropped here to keep every search returnable after sign-in.
 */
function clean(value: unknown, field: TextField): string {
  if (typeof value !== "string") return "";
  const text = value.normalize("NFC").replace(/[\p{C}\p{Z}%#\\]+/gu, " ").trim();
  return [...text].slice(0, LIMITS[field]).join("").trim();
}

export type SearchParamsSource =
  | { get(name: string): string | null }
  | Record<string, string | string[] | undefined>;

export function parseSearch(source: SearchParamsSource): CardSearchState {
  const read = (name: string): unknown => {
    if (typeof (source as { get?: unknown }).get === "function") {
      return (source as { get(name: string): string | null }).get(name);
    }
    const value = (source as Record<string, string | string[] | undefined>)[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const page = read("page");
  const number = typeof page === "string" && /^\d{1,6}$/.test(page) ? Number(page) : 1;
  return {
    q: clean(read("q"), "q"), set: clean(read("set"), "set"), rarity: clean(read("rarity"), "rarity"),
    category: clean(read("category"), "category"), type: clean(read("type"), "type"),
    page: Math.min(MAX_PAGE, Math.max(1, number)),
    ...(read("kind") === "card" ? { kind: "card" as const } : {}),
  };
}

export function searchQuery(state: CardSearchState): string {
  const query = new URLSearchParams();
  for (const field of Object.keys(LIMITS) as TextField[]) {
    const value = clean(state[field], field);
    if (value) query.set(field, value);
  }
  if (state.page > 1) query.set("page", String(state.page));
  return query.toString();
}

function withQuery(path: string, state: CardSearchState): string {
  // The view is part of the address, never of the card API's query.
  const query = [state.kind ? "kind=card" : "", searchQuery(state)].filter(Boolean).join("&");
  return query ? `${path}?${query}` : path;
}

export function searchPath(state: CardSearchState): string {
  return withQuery(CARDS_PATH, state);
}

/** The card address carries the search, so the way back is always rebuilt here. */
export function cardPath(id: string, state: CardSearchState): string {
  return withQuery(`${CARDS_PATH}/${encodeURIComponent(id)}`, state);
}

/** The API needs 2 characters of text or a filter. */
export function canSearch(state: CardSearchState): boolean {
  return [...state.q].length >= 2 || Boolean(state.set || state.rarity || state.category || state.type);
}

/** "sets" and "filters" are other endpoints, not cards. */
export function isCardId(id: string): boolean {
  return /^[A-Za-z0-9_.-]{1,50}$/.test(id) && !["sets", "filters", ".", ".."].includes(id);
}
