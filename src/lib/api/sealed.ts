import { isCardResult, type CardItem } from "./cards";
import { apiRequest, type RequestOptions } from "./client";
import { ApiError } from "./errors";
import type { Position, Transaction } from "./portfolio";

export type SealedProduct = {
  id: string; name: string; type: string; set_id: string | null; set_name: string;
  image_url: string | null; market_price: string | null; price_updated_at: string | null;
};
export type SealedSearchResult = {
  products: SealedProduct[]; page: number; page_size: number; total: number; first_download_complete: boolean;
};
export type SealedFilters = { sets: { id: string; name: string }[]; types: string[]; first_download_complete: boolean };
export type SealedDetail = SealedProduct & {
  currency: string; source: string | null; low_price: string | null; mid_price: string | null;
  high_price: string | null; checked_at: string | null;
};
export type Pull = Transaction & { market_price: string | null; value: string | null };
export type Opening = {
  transaction_id: string; traded_on: string; quantity: number; cost: string; pulls: Pull[];
  pulls_value: string | null; unpriced_pulls: number; result: string | null;
};
export type SealedHolding = { holding: Position; transactions: Transaction[]; openings: Opening[] };
export type NewSealedTransaction = {
  type: "BUY" | "SELL" | "OPEN"; quantity: number; traded_on: string; price_per_unit?: string;
} & ({ sealed_product_id: string } | { card_id: string; opened_from: string; printing?: string });

type Check = (value: unknown) => boolean;
const text: Check = value => typeof value === "string";
const flag: Check = value => typeof value === "boolean";
const count: Check = value => Number.isSafeInteger(value) && (value as number) >= 0;
const optional = (check: Check): Check => value => value === null || check(value);
const list = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const amount: Check = value => typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);
const shape = (fields: Record<string, Check>): Check => value =>
  typeof value === "object" && value !== null &&
  Object.entries(fields).every(([name, check]) => check((value as Record<string, unknown>)[name]));

const summary = {
  id: text, name: text, type: text, set_id: optional(text), set_name: text, image_url: optional(text),
  market_price: optional(amount), price_updated_at: optional(text),
};
const searchResult = shape({
  products: list(shape(summary)), page: count, page_size: value => count(value) && value !== 0,
  total: count, first_download_complete: flag,
});
export type SortedItem = { card: CardItem; product?: undefined } | { card?: undefined; product: SealedProduct };
/** One sorted list of cards and sealed products, or of either. */
export type SortedSearchResult = {
  items: SortedItem[]; page: number; page_size: number; total: number; card_total: number | null;
  sealed_total: number; stale: boolean; incomplete: boolean; more_sets: boolean;
  first_download_complete: boolean; cards_failed: boolean; sealed_failed: boolean; data_source: string | null;
};
const sortedResult = shape({
  items: list(value => {
    const entry = value as { card?: unknown; product?: unknown } | null;
    return typeof entry === "object" && entry !== null &&
      (entry.card === undefined ? shape(summary)(entry.product) : entry.product === undefined && isCardResult(entry.card));
  }),
  page: count, page_size: value => count(value) && value !== 0, total: count, card_total: optional(count),
  sealed_total: count, stale: flag, incomplete: flag, more_sets: flag, first_download_complete: flag,
  cards_failed: flag, sealed_failed: flag, data_source: optional(text),
});
const filters = shape({ sets: list(shape({ id: text, name: text })), types: list(text), first_download_complete: flag });
const detail = shape({
  ...summary, currency: text, source: optional(text), low_price: optional(amount),
  mid_price: optional(amount), high_price: optional(amount), checked_at: optional(text),
});
const entry = {
  id: text, card_id: optional(text), type: ((value: unknown) => value === "BUY" || value === "SELL" || value === "OPEN") as Check,
  quantity: count, price_per_unit: amount, printing: optional(text), traded_on: text, card_name: text,
  set_name: text, card_number: text,
};
const holding = shape({
  holding: shape({
    card_name: text, set_name: text, image_url: optional(text), sealed_product_id: text, quantity: count,
    average_cost: optional(amount), cost: amount, realized_profit: amount, market_price: optional(amount),
    value: optional(amount), unrealized_profit: optional(amount), price_updated_at: optional(text),
  }),
  transactions: list(shape(entry)),
  openings: list(shape({
    transaction_id: text, traded_on: text, quantity: count, cost: amount,
    pulls: list(shape({ ...entry, market_price: optional(amount), value: optional(amount) })),
    pulls_value: optional(amount), unpriced_pulls: count, result: optional(amount),
  })),
});
const saved = shape({ id: text });

type Options = Pick<RequestOptions, "signal" | "timeoutMs">;

async function send<T>(path: string, expected: number, valid: Check, options: RequestOptions): Promise<T> {
  const response = await apiRequest(path, options);
  if (response.status !== expected || !valid(response.data)) {
    throw new ApiError("invalid-response", "Invalid sealed product response", response.status);
  }
  return response.data as T;
}

/** ``query`` comes from sealedQuery(). */
export function searchSealed(query: string, options: Options = {}) {
  return send<SealedSearchResult>(`/api/sealed${query ? `?${query}` : ""}`, 200, searchResult, options);
}

/** ``query`` holds ``sort``, and the fields of the search being sorted. */
export function searchSorted(query: string, options: Options = {}) {
  return send<SortedSearchResult>(`/api/search?${query}`, 200, sortedResult, options);
}

export function getSealedFilters(options: Options = {}) {
  return send<SealedFilters>("/api/sealed/filters", 200, filters, options);
}

/** ``id`` must pass isProductId(). */
export function getSealed(id: string, options: Options = {}) {
  return send<SealedDetail>(`/api/sealed/${encodeURIComponent(id)}`, 200, detail, options);
}

export function getSealedHolding(userId: string, id: string, options: Options = {}) {
  return send<SealedHolding>(`/api/users/${encodeURIComponent(userId)}/portfolio/sealed/${encodeURIComponent(id)}`, 200, holding, options);
}

/** A sealed purchase, sale or opening, or a card pulled from an opening. */
export function createSealedTransaction(userId: string, data: NewSealedTransaction) {
  return send<{ id: string }>(`/api/users/${encodeURIComponent(userId)}/portfolio/transactions`, 201, saved, { method: "POST", json: data });
}
