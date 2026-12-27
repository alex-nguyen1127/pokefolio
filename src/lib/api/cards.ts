import { apiRequest, type RequestOptions } from "./client";
import { ApiError } from "./errors";

export type CardItem = {
  id: string; name: string; number: string; set_id: string | null; set_name: string;
  image_url: string | null;
  /** From the daily price list, in search results only; left out when there is none. */
  price?: string; price_from?: boolean;
};
export type CardSearchResult = {
  cards: CardItem[]; page: number; page_size: number; total: number | null;
  has_more: boolean; stale: boolean; incomplete: boolean; data_source?: string; more_sets?: boolean;
};
export type CardSet = { id: string; name: string; series: string | null };
export type CardSets = { sets: CardSet[]; stale: boolean; incomplete: boolean };
export type CardFilters = {
  rarities: string[]; categories: string[]; types: string[]; stale: boolean; incomplete: boolean;
};
export type CardPrice = {
  source: string; currency: string; printing: string;
  low: string | null; mid: string | null; high: string | null; market: string | null;
  updated_at: string | null;
};
export type CardDetail = CardItem & {
  image_large_url: string | null; card_type: string | null; types: string[]; rarity: string | null;
  hp: number | null; artist: string | null; prices: CardPrice[]; last_checked_at: string | null;
  data_source: string | null; stale: boolean;
};

type Check = (value: unknown) => boolean;
const text: Check = value => typeof value === "string";
const flag: Check = value => typeof value === "boolean";
const count: Check = value => Number.isSafeInteger(value) && (value as number) >= 0;
const optional = (check: Check): Check => value => value === null || check(value);
const list = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const amount: Check = value => typeof value === "string" && /^\d+(\.\d+)?$/.test(value);
const shape = (fields: Record<string, Check>): Check => value =>
  typeof value === "object" && value !== null &&
  Object.entries(fields).every(([name, check]) => check((value as Record<string, unknown>)[name]));

const item = {
  id: text, name: text, number: text, set_id: optional(text), set_name: text, image_url: optional(text),
};
/** A card in search results. */
export const isCardResult = shape({
  ...item, price: value => value === undefined || amount(value),
  price_from: value => value === undefined || flag(value),
});
const price = shape({
  source: text, currency: text, printing: text, low: optional(amount), mid: optional(amount),
  high: optional(amount), market: optional(amount), updated_at: optional(text),
});
const searchResult = shape({
  cards: list(isCardResult), page: count, page_size: value => count(value) && value !== 0,
  total: optional(count), has_more: flag, stale: flag, incomplete: flag,
  data_source: value => value === undefined || text(value),
  more_sets: value => value === undefined || flag(value),
});
const sets = shape({
  sets: list(shape({ id: text, name: text, series: optional(text) })), stale: flag, incomplete: flag,
});
const filters = shape({
  rarities: list(text), categories: list(text), types: list(text), stale: flag, incomplete: flag,
});
const detail = shape({
  ...item, image_large_url: optional(text), card_type: optional(text), types: list(text),
  rarity: optional(text), hp: optional(count), artist: optional(text), prices: list(price),
  last_checked_at: optional(text), data_source: optional(text), stale: flag,
});

type CardOptions = Pick<RequestOptions, "signal" | "timeoutMs">;

async function get<T>(path: string, valid: Check, options: CardOptions): Promise<T> {
  const response = await apiRequest(path, { ...options, method: "GET" });
  if (response.status !== 200 || !valid(response.data)) {
    throw new ApiError("invalid-response", "Invalid card response", response.status);
  }
  return response.data as T;
}

/** ``query`` comes from searchQuery(). */
export function searchCards(query: string, options: CardOptions = {}): Promise<CardSearchResult> {
  return get(`/api/cards?${query}`, searchResult, options);
}

export function getCardSets(options: CardOptions = {}): Promise<CardSets> {
  return get("/api/cards/sets", sets, options);
}

export function getCardFilters(options: CardOptions = {}): Promise<CardFilters> {
  return get("/api/cards/filters", filters, options);
}

/** ``id`` must pass isCardId(). */
export function getCard(id: string, options: CardOptions = {}): Promise<CardDetail> {
  return get(`/api/cards/${encodeURIComponent(id)}`, detail, options);
}
