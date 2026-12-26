/** The analytics page's range, split and ranking as they appear in its address. */
export const ANALYTICS_PATH = "/dashboard/analytics";
export const RANGES = [["1m", "1 month"], ["3m", "3 months"], ["1y", "1 year"], ["all", "All"]] as const;
export const SPLITS = [["set", "Set"], ["card", "Card"], ["rarity", "Rarity"]] as const;
export const RANKS = [["percent", "Percentage"], ["amount", "Dollars"]] as const;
export type AnalyticsState = {
  range: (typeof RANGES)[number][0];
  split: (typeof SPLITS)[number][0];
  rank: (typeof RANKS)[number][0];
  /** Left out for cards and sealed products together. */
  kind?: "card" | "sealed";
};
const STANDARD: AnalyticsState = { range: "1y", split: "set", rank: "percent" };

type Source = { get(name: string): string | null } | Record<string, string | string[] | undefined>;

export function parseAnalytics(source: Source): AnalyticsState {
  const read = (name: string) => {
    if (typeof (source as { get?: unknown }).get === "function") {
      return (source as { get(name: string): string | null }).get(name) ?? "";
    }
    const value = (source as Record<string, string | string[] | undefined>)[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  const pick = <K extends keyof AnalyticsState>(name: K, choices: readonly (readonly [AnalyticsState[K], string])[]) =>
    choices.find(([key]) => key === read(name))?.[0] ?? STANDARD[name];
  const kind = read("kind");
  return {
    range: pick("range", RANGES), split: pick("split", SPLITS), rank: pick("rank", RANKS),
    ...(kind === "card" || kind === "sealed" ? { kind } : {}),
  };
}

export function analyticsPath(state: AnalyticsState): string {
  const params = new URLSearchParams();
  if (state.kind) params.set("kind", state.kind);
  for (const name of ["range", "split", "rank"] as const) {
    if (state[name] !== STANDARD[name]) params.set(name, state[name]);
  }
  const query = params.toString();
  return query ? `${ANALYTICS_PATH}?${query}` : ANALYTICS_PATH;
}

/** The browser's IANA time zone, or UTC when it does not give one. */
export function timeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return !zone || zone === "Etc/Unknown" ? "UTC" : zone;
}

export function performanceQuery(state: AnalyticsState, zone = timeZone()): string {
  return new URLSearchParams({ range: state.range, tz: zone, ...(state.kind ? { kind: state.kind } : {}) }).toString();
}
