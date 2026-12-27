import { apiRequest, type RequestOptions } from "./client";
import { ApiError } from "./errors";

/** Set on rows of combined lists. A row without ``kind`` is a card. */
type KindFields = { kind?: "card" | "sealed"; sealed_product_id?: string | null; product_type?: string | null };
export type Transaction = KindFields & {
  id: string; card_id: string | null; type: "BUY" | "SELL" | "OPEN"; quantity: number; price_per_unit: string;
  printing: string | null; traded_on: string; card_name: string; set_name: string; card_number: string;
  opened_from?: string | null;
};
export type Position = KindFields & {
  card_id: string | null; card_name: string; card_number: string; set_name: string; image_url: string | null;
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

export type PerformancePoint = {
  date: string; total_cost: string; priced_cost: string; realized_profit: string; value: string | null;
  total_profit: string | null; unpriced_count: number; estimated: boolean;
};
export type Performance = { first_price_date: string | null; points: PerformancePoint[] };
export type AllocationGroup = {
  id: string | null; name: string; set_name: string | null; card_number: string | null;
  value: string; percentage: string; kind?: string | null;
};
type HoldingFields = KindFields & {
  card_id: string | null; card_name: string; card_number: string; set_name: string; image_url: string | null;
  printing: string | null;
};
export type RankedHolding = HoldingFields & {
  quantity: number; cost: string; value: string; unrealized_profit: string; return_percentage: string | null;
};
export type Ranking = { by_percentage: RankedHolding[]; by_amount: RankedHolding[] };
export type Sale = HoldingFields & { quantity_sold: number; quantity_owned: number; realized_profit: string };
export type Breakdown = {
  owned_count: number;
  totals: Portfolio["totals"] & { total_cost: string; total_profit: string | null };
  allocation: { set: AllocationGroup[]; card: AllocationGroup[]; rarity: AllocationGroup[] };
  best: Ranking; worst: Ranking; sales: Sale[];
  by_kind?: AllocationGroup[]; opened_cost?: string; has_history?: boolean;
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
const trade = {
  id: text, card_id: text, type: ((value: unknown) => value === "BUY" || value === "SELL") as Check, quantity: count,
  price_per_unit: amount, printing: optional(text), traded_on: text, card_name: text, set_name: text, card_number: text,
};
const transaction = shape(trade);
/** A row of a combined list: a card with its ID, or a sealed product with its own. */
const either = (fields: Record<string, Check>): Check => {
  const card = shape(fields);
  const sealed = shape({ ...fields, card_id: value => value === null, sealed_product_id: text });
  return value => {
    const kind = (value as { kind?: unknown } | null)?.kind;
    return kind === "sealed" ? sealed(value) : (kind === undefined || kind === "card") && card(value);
  };
};
const ledger = either({ ...trade, type: value => value === "BUY" || value === "SELL" || value === "OPEN" });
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
  holdings: list(either(positionFields)), page: count, page_size: value => count(value) && value !== 0,
  total: count, owned_count: count, sets: list(shape({ id: text, name: text })),
});
const holding = shape({
  ...cardFields, last_checked_at: optional(text), known_printings: list(text),
  holdings: list(shape({ ...positionFields, transactions: list(transaction) })),
});
const history = shape({ transactions: list(ledger), total: count, limit: count, offset: count });
const refreshed = shape({ updated: count, failed: count, remaining: count });
const saved = shape({ id: text });

const calendarDay: Check = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const performance = shape({
  first_price_date: optional(calendarDay),
  points: list(shape({
    date: calendarDay, total_cost: amount, priced_cost: amount, realized_profit: amount, value: optional(amount),
    total_profit: optional(amount), unpriced_count: count, estimated: value => typeof value === "boolean",
  })),
});
const groups = list(shape({
  id: optional(text), name: text, set_name: optional(text), card_number: optional(text), value: amount, percentage: amount,
}));
const ranked = list(either({
  ...cardFields, printing: optional(text), quantity: count, cost: amount, value: amount,
  unrealized_profit: amount, return_percentage: optional(amount),
}));
const ranking = shape({ by_percentage: ranked, by_amount: ranked });
const breakdown = shape({
  owned_count: count,
  totals: shape({
    value: optional(amount), priced_cost: amount, unrealized_profit: optional(amount), realized_profit: amount,
    unpriced_count: count, unpriced_cost: amount, total_cost: amount, total_profit: optional(amount),
  }),
  allocation: shape({ set: groups, card: groups, rarity: groups }), best: ranking, worst: ranking,
  sales: list(either({
    ...cardFields, printing: optional(text), quantity_sold: count, quantity_owned: count, realized_profit: amount,
  })),
  by_kind: value => value === undefined || groups(value),
  opened_cost: value => value === undefined || amount(value),
  has_history: value => value === undefined || typeof value === "boolean",
});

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

/** ``query`` comes from performanceQuery(). */
export function getPerformance(userId: string, query: string, options: Options = {}) {
  return send<Performance>(`${base(userId)}/analytics/performance?${query}`, 200, performance, options);
}

export function getBreakdown(userId: string, options: Options = {}, kind?: "card" | "sealed") {
  return send<Breakdown>(`${base(userId)}/analytics/breakdown${kind ? `?kind=${kind}` : ""}`, 200, breakdown, options);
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
