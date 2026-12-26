"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, lazy, useCallback, useState, type ReactNode } from "react";
import {
  getBreakdown, getPerformance, getPortfolio, type AllocationGroup, type Breakdown, type Performance, type RankedHolding,
} from "../../lib/api/portfolio";
import { ApiError } from "../../lib/api/errors";
import {
  RANGES, RANKS, SPLITS, analyticsPath, parseAnalytics, performanceQuery, type AnalyticsState,
} from "../../lib/analytics/view";
import { money, printingName, profit } from "../../lib/portfolio/format";
import { HISTORY_PATH, holdingPath } from "../../lib/portfolio/view";
import { useSignInRedirect } from "../cards/use-card-request";
import { eyebrowClass, linkClass } from "../cards/styles";
import { ChartTable } from "./analytics-table";
import { Refresh } from "./dashboard-portfolio";
import { Facts, LoadError, panelClass, useOwnerId } from "./shared";
import { usePortfolioRequest } from "./use-portfolio-request";

const PerformanceCharts = lazy(() => import("./analytics-charts"));
const headingClass = "text-xl font-semibold tracking-tight";

function Switch<T extends string>({ label, options, value, choose }: {
  label: string; options: readonly (readonly [T, string])[]; value: T; choose: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="mt-3 flex flex-wrap gap-2">
      {options.map(([key, name]) => (
        <button key={key} type="button" aria-pressed={key === value} onClick={() => choose(key)}
          className="min-h-11 rounded-full border border-slate-500 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 aria-pressed:border-emerald-800 aria-pressed:bg-emerald-800 aria-pressed:text-white">
          {name}
        </button>
      ))}
    </div>
  );
}

function Summary({ totals }: { totals: Breakdown["totals"] }) {
  const one = totals.unpriced_count === 1;
  return (
    <section aria-label="Summary" className={`mt-8 ${panelClass}`}>
      <Facts items={[
        ["Portfolio value", money(totals.value)], ["Total cost", money(totals.total_cost)],
        ["Unrealized profit", profit(totals.unrealized_profit)], ["Realized profit", profit(totals.realized_profit)],
        ["Total profit", profit(totals.total_profit)],
      ]} />
      {totals.unpriced_count > 0 && (
        <p className="mt-4 text-sm leading-6 text-slate-600">
          {totals.unpriced_count} {one ? "holding has" : "holdings have"} no market price and {one ? "is" : "are"} left out of value and profit on {one ? "it" : "them"}. Cost of priced holdings: {totals.value === null ? "None priced" : money(totals.priced_cost)}.
        </p>
      )}
    </section>
  );
}

function PerformanceSection({ data, failure, busy, range, choose }: {
  data?: Performance; failure?: ReactNode; busy: boolean; range: AnalyticsState["range"]; choose: (range: AnalyticsState["range"]) => void;
}) {
  const unpriced = data ? Math.max(...data.points.map(point => point.unpriced_count), 0) : 0;
  return (
    <section aria-label="Performance" aria-busy={busy} className={`mt-6 ${panelClass}`}>
      <h2 className={headingClass}>Performance</h2>
      <p className="mt-2 text-sm leading-6 text-slate-600">Prices are saved while the app runs. A day without a saved price uses the last one and is drawn dashed; days before the first price have no value.</p>
      <Switch label="Range" options={RANGES} value={range} choose={choose} />
      {data && data.first_price_date !== null && data.first_price_date === data.points.at(-1)?.date &&
        <p className="mt-3 text-sm">Only one day of prices so far, shown as a point. The line grows each day.</p>}
      {unpriced > 0 && <p className="mt-3 text-sm">Some days leave out holdings with no saved price (up to {unpriced}). Cost of priced holdings is shown too.</p>}
      {failure ? failure : !data ? <p role="status" className="mt-6 text-sm text-slate-600">Loading performance…</p> : (
        <Suspense fallback={<p role="status" className="mt-6 text-sm text-slate-600">Loading charts…</p>}>
          <PerformanceCharts points={data.points} />
        </Suspense>
      )}
    </section>
  );
}

function groupDetail(group: AllocationGroup): string {
  return group.card_number === null ? "" : `${group.set_name} · #${group.card_number}`;
}

function AllocationSection({ groups, split, choose }: {
  groups: AllocationGroup[]; split: AnalyticsState["split"]; choose: (split: AnalyticsState["split"]) => void;
}) {
  const name = SPLITS.find(([key]) => key === split)![1].toLowerCase();
  return (
    <section aria-label="Allocation" className={`mt-6 ${panelClass}`}>
      <h2 className={headingClass}>Allocation</h2>
      <Switch label="Split by" options={SPLITS} value={split} choose={choose} />
      {groups.length === 0 ? <p className="mt-4 text-sm text-slate-600">No priced value to divide yet.</p> : (
        <>
          <ul aria-label={`Share of priced value by ${name}`} className="mt-4 space-y-3">
            {groups.map(group => (
              <li key={group.id ?? ""} className="min-w-0 text-sm">
                <div className="flex flex-wrap justify-between gap-x-4">
                  <span className="min-w-0 break-words font-medium">{group.name}
                    {groupDetail(group) && <span className="block text-xs font-normal text-slate-600">{groupDetail(group)}</span>}
                  </span>
                  <span>{group.percentage}% · {money(group.value)}</span>
                </div>
                <div aria-hidden="true" className="mt-1 h-3 rounded bg-slate-100">
                  <div className="h-3 rounded bg-emerald-700 forced-colors:bg-[CanvasText]" style={{ width: `${Number(group.percentage)}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <ChartTable caption={`Allocation by ${name}`} columns={["Group", "Share", "Value"]}
            rows={groups.map(group => ({ key: group.id ?? "", cells: [
              [group.name, groupDetail(group)].filter(Boolean).join(" · "), `${group.percentage}%`, money(group.value),
            ] }))} />
        </>
      )}
    </section>
  );
}

function holdingName(item: { card_id: string; card_name: string; set_name: string; card_number: string; printing: string | null }) {
  return (
    <>
      <Link href={holdingPath(item.card_id)} prefetch={false} className={`break-words ${linkClass}`}>{item.card_name}</Link>
      <span className="block text-xs text-slate-600">{item.set_name} · #{item.card_number} · {printingName(item.printing)}</span>
    </>
  );
}

function percent(value: string | null): string {
  if (value === null) return "No percentage (cost $0)";
  return `${Number(value) > 0 ? "+" : ""}${value}%`;
}

function Ranked({ title, items, none }: { title: string; items: RankedHolding[]; none: string }) {
  return (
    <div className="min-w-0">
      <h3 className="font-semibold">{title}</h3>
      {items.length === 0 ? <p className="mt-2 text-sm text-slate-600">{none}</p> : (
        <ol aria-label={title} className="mt-2 space-y-3">
          {items.map(item => (
            <li key={`${item.card_id} ${item.printing ?? ""}`} className="border-t border-slate-100 pt-2 text-sm">
              {holdingName(item)}
              <p className="font-semibold">{profit(item.unrealized_profit)} · {percent(item.return_percentage)}</p>
              <p className="text-xs text-slate-600">Value {money(item.value)}, cost {money(item.cost)}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function RankingSection({ data, rank, choose }: {
  data: Breakdown; rank: AnalyticsState["rank"]; choose: (rank: AnalyticsState["rank"]) => void;
}) {
  const list = rank === "percent" ? "by_percentage" : "by_amount";
  const unpriced = data.totals.unpriced_count;
  return (
    <section aria-label="Best and worst" className={`mt-6 ${panelClass}`}>
      <h2 className={headingClass}>Best and worst</h2>
      <Switch label="Rank by" options={RANKS} value={rank} choose={choose} />
      {unpriced > 0 && <p className="mt-3 text-sm text-slate-600">{unpriced} {unpriced === 1 ? "holding" : "holdings"} without a price {unpriced === 1 ? "is" : "are"} not ranked.</p>}
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        <Ranked title="Best" items={data.best[list]} none="No holding is in profit." />
        <Ranked title="Worst" items={data.worst[list]} none="No holding is at a loss." />
      </div>
    </section>
  );
}

function Sales({ sales }: { sales: Breakdown["sales"] }) {
  return (
    <section aria-label="Sales by realized profit" className={`mt-6 ${panelClass}`}>
      <h2 className={headingClass}>Sales by realized profit</h2>
      {sales.length === 0 ? <p className="mt-3 text-sm text-slate-600">No sales yet.</p> : (
        <ul className="mt-3 space-y-3">
          {sales.map(item => (
            <li key={`${item.card_id} ${item.printing ?? ""}`} className="border-t border-slate-100 pt-2 text-sm">
              {holdingName(item)}
              <p className="font-semibold">{profit(item.realized_profit)}</p>
              <p className="text-xs text-slate-600">{item.quantity_sold} sold, {item.quantity_owned} still owned</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NothingOwned() {
  return (
    <section aria-labelledby="analytics-empty-heading" className="mt-8 rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center sm:px-10">
      <h2 id="analytics-empty-heading" className={headingClass}>Your portfolio starts here</h2>
      <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-600">You don’t own any cards yet. Find a card and record your first purchase.</p>
      <p className="mt-5"><Link href="/dashboard/cards" prefetch={false} className={linkClass}>Find cards to add</Link></p>
    </section>
  );
}

export function AnalyticsView() {
  const userId = useOwnerId();
  const state = parseAnalytics(useSearchParams());
  const path = analyticsPath(state);
  const query = performanceQuery(state);
  const loadBreakdown = useCallback((_: string, options: { signal: AbortSignal }) => getBreakdown(userId, options), [userId]);
  // The answer keeps its query, so one range is never shown under another's button.
  const loadPerformance = useCallback((key: string, options: { signal: AbortSignal }) =>
    getPerformance(userId, key, options).then(data => ({ key, data })), [userId]);
  // A holding without a printing never has a price, so refreshing cannot help if none has one.
  const loadPrintings = useCallback(async (key: string, options: { signal: AbortSignal }) => {
    if (key !== "check") return false;
    for (let page = 1; ; page++) {
      const answer = await getPortfolio(userId, page === 1 ? "" : `page=${page}`, options);
      if (answer.holdings.some(item => item.printing !== null)) return false;
      if (page * answer.page_size >= answer.total) return answer.total > 0;
    }
  }, [userId]);
  const breakdown = usePortfolioRequest("breakdown", loadBreakdown);
  const performance = usePortfolioRequest(query, loadPerformance);
  const [signedOut, setSignedOut] = useState<ApiError>();
  const [askedForPrices, setAskedForPrices] = useState(false);
  // From the last answer whatever its range: it must not change while another range loads,
  // or the prices panel would go and stop a refresh that is running.
  const noPriceYet = Boolean(breakdown.data?.owned_count) && performance.data?.data.first_price_date === null;
  const printings = usePortfolioRequest(noPriceYet ? "check" : "skip", loadPrintings);
  // Unknown until answered; if the check fails, refreshing is still offered.
  const needsPrinting = printings.error ? false : printings.loading ? undefined : printings.data;
  // A later range that fails is reported in its own section, leaving the rest in place.
  const error = breakdown.error ??
    (performance.error && (performance.error.status === 401 || !performance.data) ? performance.error : undefined);
  useSignInRedirect([breakdown.error, performance.error].find(item => item?.status === 401) ?? signedOut, path);

  function reload() {
    breakdown.reload();
    performance.reload();
    printings.reload();
  }
  // Reads the address: a pushState may not have rendered yet.
  function go(change: Partial<AnalyticsState>) {
    const current = parseAnalytics(new URLSearchParams(window.location.search));
    const next = analyticsPath({ ...current, ...change });
    if (next !== analyticsPath(current)) window.history.pushState(null, "", next);
  }

  const data = breakdown.data;
  const series = performance.data?.key === query ? performance.data.data : undefined;
  const traded = data && (data.owned_count > 0 || data.sales.length > 0);
  return (
    <>
      <p className={eyebrowClass}>YOUR COLLECTION</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Analytics</h1>
      {error ? <LoadError error={error} retry={reload} returnTo={path} /> :
        !data ? <p role="status" className="mt-8 text-sm text-slate-600">Loading your analytics…</p> : (
        <>
          {data.owned_count === 0 && <NothingOwned />}
          {traded && (
            <>
              <Summary totals={data.totals} />
              {noPriceYet && needsPrinting === true && (
                <section aria-label="Prices" className={`mt-6 ${panelClass}`}>
                  <p className="text-sm leading-6">A price needs a printing, and none of your holdings has one. To get prices, delete the purchase in <Link href={HISTORY_PATH} prefetch={false} className={linkClass}>History</Link> and record it again with its printing.</p>
                </section>
              )}
              {((noPriceYet && needsPrinting === false) || (askedForPrices && data.owned_count > 0 && needsPrinting !== true)) && (
                <section aria-label="Prices" className={`mt-6 ${panelClass}`}>
                  {noPriceYet && <p className="text-sm">No saved price yet. Refresh prices to start your history.</p>}
                  <Refresh userId={userId} done={failure => {
                    setAskedForPrices(true);
                    if (failure?.status === 401) setSignedOut(failure);
                    else reload();
                  }} />
                </section>
              )}
              <PerformanceSection data={series} failure={performance.error && <LoadError error={performance.error} retry={performance.reload} returnTo={path} />} busy={performance.loading} range={state.range} choose={range => go({ range })} />
              <AllocationSection groups={data.allocation[state.split]} split={state.split} choose={split => go({ split })} />
              <RankingSection data={data} rank={state.rank} choose={rank => go({ rank })} />
              <Sales sales={data.sales} />
            </>
          )}
        </>
      )}
    </>
  );
}
