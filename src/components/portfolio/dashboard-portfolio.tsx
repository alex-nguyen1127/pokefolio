"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getPortfolio, refreshPrices, type Portfolio, type Position } from "../../lib/api/portfolio";
import { ApiError } from "../../lib/api/errors";
import { day, money, printingName, profit } from "../../lib/portfolio/format";
import {
  SORTS, dashboardPath, dashboardQuery, itemPath, parseDashboard, type DashboardState, type Kind, type Sort,
} from "../../lib/portfolio/view";
import { CardImage } from "../cards/card-image";
import { useSignInRedirect } from "../cards/use-card-request";
import { fieldClass, linkClass, primaryButton, secondaryButton } from "../cards/styles";
import { Facts, KindSwitch, LoadError, Pager, SealedBadge, panelClass, useOwnerId } from "./shared";
import { usePortfolioRequest } from "./use-portfolio-request";

// Once this document has seen holdings, the server's "nothing yet" is out of date.
let seenHoldings = false;

function priceNote(item: Position): string {
  return item.market_price === null ? "Unavailable" : `${money(item.market_price)} as of ${day(item.price_updated_at)}`;
}

function Empty({ kind }: { kind?: Kind }) {
  return (
    <section aria-labelledby="portfolio-empty-heading" className="mt-9 rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center sm:px-10">
      <h2 id="portfolio-empty-heading" className="text-xl font-semibold tracking-tight">Your portfolio starts here</h2>
      <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-600">{kind === "sealed" ? "You don’t own any sealed products. Find one and record a purchase." : kind === "card" ? "You don’t own any cards. Find a card and record a purchase." : "You don’t own any cards or sealed products. Find one and record a purchase."}</p>
      <p className="mt-5"><Link href={kind === "sealed" ? "/dashboard/cards?kind=sealed" : "/dashboard/cards"} prefetch={false} className={linkClass}>{kind === "sealed" ? "Find sealed products to add" : "Find cards to add"}</Link></p>
    </section>
  );
}

function Totals({ totals }: { totals: Portfolio["totals"] }) {
  return (
    <section aria-label="Totals" className={`mt-8 ${panelClass}`}>
      <Facts items={[
        ["Portfolio value", money(totals.value)], ["Cost of priced holdings", money(totals.priced_cost)],
        ["Unrealized profit", profit(totals.unrealized_profit)], ["Realized profit", profit(totals.realized_profit)],
      ]} />
      {totals.unpriced_count > 0 && (
        <p className="mt-4 text-sm leading-6 text-slate-600">
          {totals.unpriced_count} {totals.unpriced_count === 1 ? "holding has" : "holdings have"} no market price and {totals.unpriced_count === 1 ? "is" : "are"} left out of value and unrealized profit. Cost of {totals.unpriced_count === 1 ? "that holding" : "those holdings"}: {money(totals.unpriced_cost)}.
        </p>
      )}
    </section>
  );
}

function Holdings({ holdings }: { holdings: Position[] }) {
  const key = (item: Position) => `${item.card_id ?? `sealed ${item.sealed_product_id}`} ${item.printing ?? ""}`;
  const name = (item: Position) =>
    <Link href={itemPath(item)} prefetch={false} className={linkClass}>{item.card_name}</Link>;
  const sealed = (item: Position) => item.kind === "sealed";
  const about = (item: Position) => sealed(item) ? <><SealedBadge />{item.set_name}</> : <>{item.set_name} · #{item.card_number}</>;
  const form = (item: Position) => sealed(item) ? item.product_type ?? "Sealed" : printingName(item.printing);
  const mixed = holdings.some(sealed);
  return (
    <>
      <div className="mt-5 hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Your holdings</caption>
          <thead className="border-b border-slate-200 text-xs text-slate-500">
            <tr>{[mixed ? "Item" : "Card", mixed ? "Printing or type" : "Printing", "Quantity", "Average cost", "Cost", "Market price", "Value", "Unrealized profit"].map(label =>
              <th key={label} scope="col" className="px-3 py-3 font-medium">{label}</th>)}</tr>
          </thead>
          <tbody>
            {holdings.map(item => (
              <tr key={key(item)} className="border-b border-slate-100 align-top last:border-0">
                <th scope="row" className="px-3 py-3 font-normal">{name(item)}<span className="block text-xs text-slate-600">{about(item)}</span></th>
                <td className="px-3 py-3">{form(item)}</td>
                <td className="px-3 py-3">{item.quantity}</td>
                <td className="px-3 py-3">{money(item.average_cost)}</td>
                <td className="px-3 py-3">{money(item.cost)}</td>
                <td className="px-3 py-3">{priceNote(item)}</td>
                <td className="px-3 py-3 font-semibold">{money(item.value)}</td>
                <td className="px-3 py-3">{profit(item.unrealized_profit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul aria-label="Your holdings" className="mt-5 space-y-3 lg:hidden">
        {holdings.map(item => (
          <li key={key(item)} className={panelClass}>
            <div className="flex gap-3">
              <div className="w-14 shrink-0"><CardImage url={item.image_url} alt="" /></div>
              <div className="min-w-0">
                <h3 className="break-words">{name(item)}</h3>
                <p className="wrap-anywhere text-xs leading-5 text-slate-600">{about(item)} · {form(item)}</p>
              </div>
            </div>
            <div className="mt-3">
              <Facts items={[
                ["Quantity", String(item.quantity)], ["Average cost", money(item.average_cost)], ["Cost", money(item.cost)],
                ["Market price", priceNote(item)], ["Value", money(item.value)], ["Unrealized profit", profit(item.unrealized_profit)],
              ]} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Updates saved prices in batches until every due card has had one turn. */
export function Refresh({ userId, done }: { userId: string; done: (error?: ApiError) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => {
    running.current?.abort();
    running.current = null;
    setBusy(false);
    setMessage("");
  }, []);
  async function refresh() {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setMessage("Refreshing prices…");
    let updated = 0, failed = 0, total: number | undefined;
    let error: ApiError | undefined;
    try {
      for (;;) {
        const batch = await refreshPrices(userId, { signal: controller.signal, timeoutMs: 30_000 });
        if (controller.signal.aborted) return;
        total ??= batch.updated + batch.failed + batch.remaining;
        updated += batch.updated;
        failed += batch.failed;
        // Each pass must try something, and no more than the first count, so this ends.
        if (!batch.remaining || batch.updated + batch.failed === 0 || updated + failed >= total) break;
        setMessage(`Refreshing prices… ${updated + failed} of ${total} cards checked.`);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to refresh");
    }
    running.current = null;
    setBusy(false);
    const left = total === undefined ? 0 : Math.max(0, total - updated - failed);
    const parts = error ? ["The refresh stopped. Some prices may not have been updated."] :
      total === 0 ? ["No cards were due for a price check."] :
      [`Prices updated for ${updated} ${updated === 1 ? "card" : "cards"}.`];
    if (failed) parts.push(`${failed} could not be updated; saved prices are kept.`);
    if (!error && left) parts.push(`${left} not checked yet. Try again in a minute.`);
    setMessage(parts.join(" "));
    done(error);
  }
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      {/* aria-disabled keeps focus on the button while it works. */}
      <button type="button" onClick={refresh} aria-disabled={busy} className={`${secondaryButton} aria-disabled:opacity-50`}>Refresh prices</button>
      <p role="status" data-testid="refresh-status" className="min-w-0 text-sm text-slate-600">{message}</p>
    </div>
  );
}

export function DashboardPortfolio({ initiallyEmpty = false }: { initiallyEmpty?: boolean }) {
  const userId = useOwnerId();
  const state = parseDashboard(useSearchParams());
  const path = dashboardPath(state);
  // The answer says which view it is of, so totals never show under another's name.
  const load = useCallback((query: string, options: { signal: AbortSignal }) =>
    getPortfolio(userId, query, options).then(data => ({ kind: new URLSearchParams(query).get("kind") ?? undefined, data })), [userId]);
  const request = usePortfolioRequest(dashboardQuery(state), load);
  const [signedOut, setSignedOut] = useState<ApiError>();
  useSignInRedirect(request.error?.status === 401 ? request.error : signedOut, path);
  const [draft, setDraft] = useState(state.q);
  const [shownText, setShownText] = useState(state.q);
  // Text this page has just put in the address; the box already holds it or something newer.
  const [sentText, setSentText] = useState<string | null>(null);
  if (shownText !== state.q) {
    // Back and Forward put the address bar's text in the box.
    setShownText(state.q);
    setSentText(null);
    if (state.q !== sentText) setDraft(state.q);
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const searchId = useId();
  const setId = useId();
  const sortId = useId();
  const orderId = useId();
  const data = request.error || request.data?.kind !== state.kind ? undefined : request.data?.data;
  useEffect(() => { if (data?.owned_count) seenHoldings = true; }, [data]);

  // Actions read the address: a pushState may not have rendered yet.
  const latest = () => parseDashboard(new URLSearchParams(window.location.search));
  function go(change: Partial<DashboardState>) {
    const next = { ...latest(), page: 1, ...change };
    if (dashboardPath(next) === dashboardPath(latest())) request.reload();
    else window.history.pushState(null, "", dashboardPath(next));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = parseDashboard({ q: draft }).q;
    if (q !== state.q) setSentText(q);
    go({ q });
  }
  function clear() {
    setDraft("");
    if (state.q) setSentText("");
    go({ q: "", set: "" });
  }
  function turn(page: number) {
    go({ page });
    heading.current?.focus();
  }

  if (!request.data && !request.error && initiallyEmpty && !seenHoldings && !state.kind) return <Empty />;
  // The switch stays in one place, so that it keeps the focus while the view loads.
  const view = (body: ReactNode, choice = true) => (
    <>
      {choice && <KindSwitch value={state.kind} choose={kind => go({ kind, set: "" })} />}
      {body}
    </>
  );
  if (request.error) return view(<LoadError error={request.error} retry={request.reload} returnTo={path} />, Boolean(state.kind));
  if (!data) return view(<p role="status" className="mt-8 text-sm text-slate-600">Loading your portfolio…</p>, Boolean(state.kind || request.data));
  if (data.owned_count === 0) {
    return view(
      <>
        {Number(data.totals.realized_profit) !== 0 && <p className="mt-6 text-sm">{state.kind === "card" ? "Realized profit from past sales" : "Realized profit so far"}: <strong>{profit(data.totals.realized_profit)}</strong></p>}
        <Empty kind={state.kind} />
      </>, Boolean(state.kind || Number(data.totals.realized_profit) !== 0));
  }

  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  const status = request.loading ? "Loading holdings…" :
    data.total === 0 ? "No holdings match your search." :
    state.page > pages ? `There are no results on page ${state.page}.` :
    `Page ${state.page} of ${pages} · ${data.total} ${data.total === 1 ? "holding" : "holdings"}`;
  return view(
    <>
      <Totals totals={data.totals} />
      {state.kind !== "sealed" && <Refresh userId={userId} done={error => {
        if (error?.status === 401) setSignedOut(error);
        else request.reload();
      }} />}
      {(state.kind === "sealed" || data.holdings.some(item => item.kind === "sealed")) &&
        <p className="mt-3 text-sm text-slate-600">Sealed prices update daily; each shows its own date.</p>}

      <section aria-label="Holdings" aria-busy={request.loading} className="mt-9">
        <h2 ref={heading} tabIndex={-1} className="rounded text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Holdings</h2>
        <form role="search" aria-label="Holdings" onSubmit={submit} className={`mt-4 grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4 ${panelClass}`}>
          <div className="min-w-0">
            <label htmlFor={searchId} className="text-sm font-medium">Search holdings</label>
            <input id={searchId} type="search" value={draft} maxLength={100} autoComplete="off" onChange={event => setDraft(event.target.value)} className={fieldClass} />
          </div>
          <div className="min-w-0">
            <label htmlFor={setId} className="text-sm font-medium">Set</label>
            <select id={setId} value={state.set} onChange={event => go({ set: event.target.value })} className={fieldClass}>
              <option value="">All sets</option>
              {state.set && !data.sets.some(set => set.id === state.set) && <option value={state.set}>Selected set</option>}
              {data.sets.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={sortId} className="text-sm font-medium">Sort by</label>
            <select id={sortId} value={state.sort} onChange={event => go({ sort: event.target.value as Sort })} className={fieldClass}>
              {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={orderId} className="text-sm font-medium">Order</label>
            <select id={orderId} value={state.order} onChange={event => go({ order: event.target.value === "asc" ? "asc" : "desc" })} className={fieldClass}>
              <option value="desc">Highest or latest first</option>
              <option value="asc">Lowest or earliest first</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={primaryButton}>Search</button>
            <button type="button" onClick={clear} className={secondaryButton}>Clear</button>
          </div>
        </form>
        <p role="status" data-testid="holdings-status" className="mt-4 text-sm text-slate-600">{status}</p>
        {data.holdings.length > 0 && <Holdings holdings={data.holdings} />}
        {!request.loading && data.total > 0 && <Pager page={state.page} pages={pages} turn={turn} />}
      </section>
    </>);
}
