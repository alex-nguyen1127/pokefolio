/** Dashboard and history state as it appears in page addresses and API queries. */
export const SORTS = [["value", "Value"], ["profit", "Unrealized profit"], ["name", "Name"], ["quantity", "Quantity"], ["date", "Last traded"]] as const;
export type Sort = (typeof SORTS)[number][0];
/** Cards or sealed products only. Left out, both in state and address, for all of them. */
export type Kind = "card" | "sealed";
export type DashboardState = { q: string; set: string; sort: Sort; order: "asc" | "desc"; page: number; kind?: Kind };
export type HistoryState = { q: string; type: "" | "BUY" | "SELL" | "OPEN"; card: string; from: string; to: string; page: number; kind?: Kind };

export const DASHBOARD_PATH = "/dashboard";
export const HISTORY_PATH = "/dashboard/transactions";
export const HISTORY_SIZE = 20;
const MAX_PAGE = 10_000;

type Source = { get(name: string): string | null } | Record<string, string | string[] | undefined>;

function reader(source: Source) {
  return (name: string): string => {
    if (typeof (source as { get?: unknown }).get === "function") {
      return (source as { get(name: string): string | null }).get(name) ?? "";
    }
    const value = (source as Record<string, string | string[] | undefined>)[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
}

/** safeReturnPath() refuses control characters, "%", "#" and "\", so they are dropped. */
function clean(value: string, limit: number): string {
  const text = value.normalize("NFC").replace(/[\p{C}\p{Z}%#\\]+/gu, " ").trim();
  return [...text].slice(0, limit).join("").trim();
}

function kindOf(value: string): { kind?: Kind } {
  return value === "card" || value === "sealed" ? { kind: value } : {};
}

function pageNumber(value: string): number {
  return /^\d{1,6}$/.test(value) ? Math.min(MAX_PAGE, Math.max(1, Number(value))) : 1;
}

function day(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value) ? value : "";
}

export function parseDashboard(source: Source): DashboardState {
  const read = reader(source);
  const sort = SORTS.find(([key]) => key === read("sort"))?.[0] ?? "value";
  return {
    q: clean(read("q"), 100), set: clean(read("set"), 260), sort,
    order: read("order") === "asc" ? "asc" : "desc", page: pageNumber(read("page")), ...kindOf(read("kind")),
  };
}

export function parseHistory(source: Source): HistoryState {
  const read = reader(source);
  const type = read("type");
  const card = read("card");
  return {
    q: clean(read("q"), 100), type: type === "BUY" || type === "SELL" || type === "OPEN" ? type : "",
    card: /^[A-Za-z0-9_.-]{1,50}$/.test(card) ? card : "",
    from: day(read("from")), to: day(read("to")), page: pageNumber(read("page")), ...kindOf(read("kind")),
  };
}

function query(entries: [string, string, string?][]): string {
  const params = new URLSearchParams();
  for (const [name, value, standard = ""] of entries) if (value !== standard) params.set(name, value);
  return params.toString();
}
const join = (path: string, search: string) => search ? `${path}?${search}` : path;

/** The same names are used by the page address and the API. */
export function dashboardQuery(state: DashboardState): string {
  return query([["kind", state.kind ?? ""], ["q", state.q], ["set", state.set], ["sort", state.sort, "value"], ["order", state.order, "desc"], ["page", String(state.page), "1"]]);
}
export const dashboardPath = (state: DashboardState) => join(DASHBOARD_PATH, dashboardQuery(state));

export function historyPath(state: HistoryState): string {
  return join(HISTORY_PATH, query([["kind", state.kind ?? ""], ["q", state.q], ["type", state.type], ["card", state.card], ["from", state.from], ["to", state.to], ["page", String(state.page), "1"]]));
}
export function historyQuery(state: HistoryState): string {
  const params = new URLSearchParams(query([["kind", state.kind ?? ""], ["q", state.q], ["type", state.type], ["card_id", state.card], ["from", state.from], ["to", state.to]]));
  params.set("limit", String(HISTORY_SIZE));
  params.set("offset", String((state.page - 1) * HISTORY_SIZE));
  return params.toString();
}

export const holdingPath = (cardId: string) => `/dashboard/holdings/${encodeURIComponent(cardId)}`;
export const sealedHoldingPath = (sealedId: string) => `/dashboard/holdings/sealed/${encodeURIComponent(sealedId)}`;

/** The holding page of a row in a combined list. */
export function itemPath(item: { card_id: string | null; sealed_product_id?: string | null }): string {
  return item.card_id === null ? sealedHoldingPath(item.sealed_product_id ?? "") : holdingPath(item.card_id);
}
