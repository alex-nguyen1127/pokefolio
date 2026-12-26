import { apiRequest, type RequestOptions } from "./client";
import { ApiError } from "./errors";

export type Transaction = {
  id: string; card_id: string; type: "BUY" | "SELL"; quantity: number; price_per_unit: string;
  printing: string | null; traded_on: string; card_name: string; set_name: string; card_number: string;
};
export type Position = {
  card_id: string; card_name: string; card_number: string; set_name: string; image_url: string | null;
  printing: string | null; quantity: number; average_cost: string | null; cost: string;
  realized_profit: string; market_price: string | null; value: string | null;
  unrealized_profit: string | null; price_updated_at: string | null;
};
export type Portfolio = {
  totals: {
    value: string | null; priced_cost: string; unrealized_profit: string | null;
    realized_profit: string; unpriced_count: number; unpriced_cost: string;
  };
  holdings: Position[]; page: number; page_size: number; total: number; owned_count: number;
  sets: { id: string; name: string }[];
};
export type CardHolding = {
  card_id: string; card_name: string; card_number: string; set_name: string; image_url: string | null;
  last_checked_at: string | null; known_printings: string[];
  holdings: (Position & { transactions: Transaction[] })[];
};
export type History = { transactions: Transaction[]; total: number; limit: number; offset: number };
export type RefreshResult = { updated: number; failed: number; remaining: number };
export type NewTransaction = {
  card_id: string; type: "BUY" | "SELL"; quantity: number; price_per_unit: string;
  traded_on: string; printing?: string;
};

type Check = (value: unknown) => boolean;
const text: Check = value => typeof value === "string";
const count: Check = value => Number.isSafeInteger(value) && (value as number) >= 0;
const optional = (check: Check): Check => value => value === null || check(value);
const list = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const amount: Check = value => typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);
const shape = (fields: Record<string, Check>): Check => value =>
  typeof value === "object" && value !== null &&
  Object.entries(fields).every(([name, check]) => check((value as Record<string, unknown>)[name]));

const cardFields = { card_id: text, card_name: text, card_number: text, set_name: text, image_url: optional(text) };
const transaction = shape({
  id: text, card_id: text, type: value => value === "BUY" || value === "SELL", quantity: count,
  price_per_unit: amount, printing: optional(text), traded_on: text, card_name: text, set_name: text, card_number: text,
});
const positionFields = {
  ...cardFields, printing: optional(text), quantity: count, average_cost: optional(amount), cost: amount,
  realized_profit: amount, market_price: optional(amount), value: optional(amount),
  unrealized_profit: optional(amount), price_updated_at: optional(text),
};
const portfolio = shape({
  totals: shape({
    value: optional(amount), priced_cost: amount, unrealized_profit: optional(amount),
    realized_profit: amount, unpriced_count: count, unpriced_cost: amount,
  }),
  holdings: list(shape(positionFields)), page: count, page_size: value => count(value) && value !== 0,
  total: count, owned_count: count, sets: list(shape({ id: text, name: text })),
});
const holding = shape({
  ...cardFields, last_checked_at: optional(text), known_printings: list(text),
  holdings: list(shape({ ...positionFields, transactions: list(transaction) })),
});
const history = shape({ transactions: list(transaction), total: count, limit: count, offset: count });
const refreshed = shape({ updated: count, failed: count, remaining: count });
const saved = shape({ id: text });

type Options = Pick<RequestOptions, "signal" | "timeoutMs">;
const base = (userId: string) => `/api/users/${encodeURIComponent(userId)}`;

async function send<T>(path: string, expected: number, valid: Check, options: RequestOptions): Promise<T> {
  const response = await apiRequest(path, options);
  if (response.status !== expected || !valid(response.data)) {
    throw new ApiError("invalid-response", "Invalid portfolio response", response.status);
  }
  return response.data as T;
}

/** ``query`` comes from dashboardQuery(). */
export function getPortfolio(userId: string, query: string, options: Options = {}) {
  return send<Portfolio>(`${base(userId)}/portfolio${query ? `?${query}` : ""}`, 200, portfolio, options);
}

export function getHistory(userId: string, query: string, options: Options = {}) {
  return send<History>(`${base(userId)}/portfolio/history?${query}`, 200, history, options);
}

export function getCardHolding(userId: string, cardId: string, options: Options = {}) {
  return send<CardHolding>(`${base(userId)}/portfolio/${encodeURIComponent(cardId)}`, 200, holding, options);
}

export function refreshPrices(userId: string, options: Options = {}) {
  return send<RefreshResult>(`${base(userId)}/portfolio/refresh-prices`, 200, refreshed, { ...options, method: "POST" });
}

export function createTransaction(userId: string, data: NewTransaction) {
  return send<{ id: string }>(`${base(userId)}/transactions`, 201, saved, { method: "POST", json: data });
}

export async function deleteTransaction(userId: string, id: string): Promise<void> {
  const response = await apiRequest(`${base(userId)}/transactions/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (response.status !== 204) throw new ApiError("invalid-response", "Invalid portfolio response", response.status);
}

/** Whether a failed write may still have been applied, so it must not be repeated blindly. */
export function outcomeUnknown(error: ApiError): boolean {
  return error.kind !== "http" || (error.status ?? 500) >= 500;
}
