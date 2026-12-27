"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, createContext, useContext, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CardItem, CardSearchResult } from "../../lib/api/cards";
import { ApiError } from "../../lib/api/errors";
import {
  getSealedFilters, searchSealed, searchSorted, type SealedProduct, type SealedSearchResult, type SortedSearchResult,
} from "../../lib/api/sealed";
import { canSearch, parseSearch, searchPath, searchQuery } from "../../lib/cards/search";
import { money } from "../../lib/portfolio/format";
import type { Kind } from "../../lib/portfolio/view";
import {
  listProductPath, parseSealedSearch, sealedProductPath, sealedQuery, sealedSearchPath, type SealedSearchState,
} from "../../lib/sealed/search";
import { CardImage } from "../cards/card-image";
import {
  CardFailure, CardSearch, CardTile, CardWarning, RESULTS_GRID, ResultPages, ResultsSection, SortChoice, TILE,
  type ResultsProps,
} from "../cards/card-search";
import { useSignInRedirect } from "../cards/use-card-request";
import { errorClass, eyebrowClass, fieldClass, linkClass, primaryButton, secondaryButton, warningClass } from "../cards/styles";
import { KindSwitch, LoadError, Pager, SealedBadge } from "../portfolio/shared";
import { usePortfolioRequest } from "../portfolio/use-portfolio-request";

const STILL_DOWNLOADING = "The first download of sealed products isn’t finished, so some may be missing.";

/** The answer keeps its query, so one search is never shown as another's. */
const load = (query: string, options: { signal: AbortSignal }) =>
  searchSealed(query, options).then(data => ({ query, data }));
/** An empty query asks for nothing. */
const loadIfAsked = (query: string, options: { signal: AbortSignal }) =>
  query ? load(query, options) : new Promise<never>(() => {});
const loadFilters = (_: string, options: { signal: AbortSignal }) => getSealedFilters(options);
const address = () => new URLSearchParams(window.location.search);
const loadSorted = (query: string, options: { signal: AbortSignal }) =>
  query ? searchSorted(query, options).then(data => ({ query, data })) : new Promise<never>(() => {});

/** The query of a sorted search; empty without a sort, or while there is nothing to search. */
function sortedQuery(params: URLSearchParams, sealed: boolean): string {
  if (sealed) {
    const state = parseSealedSearch(params);
    return state.sort ? [sealedQuery(state), "kind=sealed", `sort=${state.sort}`].filter(Boolean).join("&") : "";
  }
  const state = parseSearch(params);
  return state.sort && canSearch(state) ?
    [searchQuery(state), state.kind ? "kind=card" : "", `sort=${state.sort}`].filter(Boolean).join("&") : "";
}

/** The sorted search on screen: its answer, its failure and how to ask again. */
type Sorted = { data?: SortedSearchResult; error?: ApiError; loading: boolean; reload: () => void };
const SortedSearch = createContext<Sorted>({ loading: false, reload: () => {} });

/**
 * Asked for above the views, as a hidden page reads another address and may mount
 * them afresh. The answer to the same search stays while it is asked again, so that
 * Back keeps the scroll position; it is never one of another search.
 */
function useSorted(query: string): Sorted {
  const request = usePortfolioRequest(query, loadSorted);
  const found = request.data?.query === query ? request.data.data : undefined;
  const [kept, setKept] = useState<{ query: string; data: SortedSearchResult }>();
  if (found && !request.error && found !== kept?.data) setKept({ query, data: found });
  const error = query ? request.error : undefined;
  const data = error ? undefined : found ?? (kept?.query === query ? kept.data : undefined);
  return { data, error, loading: Boolean(query) && request.loading, reload: request.reload };
}

/** What a sorted search shows below its status, for each of the three views. */
function SortedList({ sorted, page, href, state, turn, firstPage, path, heading }: {
  sorted: Sorted; page: number; path: string; heading: { current: HTMLElement | null };
  state?: ResultsProps["state"]; href: (id: string) => string; turn: (page: number) => void; firstPage: () => void;
}) {
  const { data, error } = sorted;
  const retry = () => { heading.current?.focus(); sorted.reload(); };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const beyond = data && data.items.length === 0 && page > 1;
  return (
    <>
      {error && (state ? <CardFailure error={error} path={path} retry={retry} /> :
        <LoadError what="sealed products" error={error} returnTo={path} retry={retry} />)}
      {data?.cards_failed && <CardFailure error={new ApiError("http", "Card search failed", 503)} path={path} retry={retry} />}
      {data?.sealed_failed && (
        <div role="alert" className={`mt-4 ${errorClass}`}>
          <p>We couldn’t load sealed products.</p>
          <button type="button" onClick={retry} className={`mt-2 ${linkClass}`}>Try again<span className="sr-only"> for sealed products</span></button>
        </div>
      )}
      {data && <CardWarning data={data} retry={retry} />}
      {data && !data.first_download_complete && <p role="status" className={`mt-4 ${warningClass}`}>{STILL_DOWNLOADING}</p>}
      {beyond && <button type="button" onClick={firstPage} className={`mt-4 ${secondaryButton}`}>Go to page 1</button>}
      {data && data.items.length > 0 && (
        <ul className={`${RESULTS_GRID}${data.items.some(item => item.product) ? " auto-rows-fr" : ""}`}>
          {data.items.map(item => item.card ?
            state && <CardTile key={`card ${item.card.id}`} card={item.card} state={state} /> :
            <ProductTile key={`product ${item.product.id}`} product={item.product} href={href(item.product.id)} />)}
        </ul>
      )}
      {data && !beyond && (page > 1 || page < pages) && (state ?
        <ResultPages page={page} pages={pages} more={page < pages} turn={step => turn(step)} /> :
        <Pager page={page} pages={pages} turn={turn} />)}
    </>
  );
}

/** All or Cards with a chosen sort. */
function SortedResults({ state, path, query, heading, turn, firstPage }: ResultsProps) {
  const sorted = useContext(SortedSearch);
  useSignInRedirect(sorted.error, path);
  const { data } = sorted;
  const cardsOnly = Boolean(state.rarity || state.category || state.type);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  let status = "";
  if (query === null) status = "Enter at least 2 characters or choose a filter to search.";
  else if (sorted.error) status = "";
  else if (!data) status = "Searching cards…";
  else if (data.items.length === 0 && state.page > 1) status = `There are no results on page ${state.page}.`;
  else if (data.total === 0) status = data.cards_failed ? "" : data.incomplete ? "No saved cards match your search." : "No cards match your search.";
  else {
    const counts = [
      data.card_total !== null && !data.cards_failed && (data.card_total > 0 || !data.sealed_total) ? counted(data.card_total, "card") : "",
      data.sealed_total ? counted(data.sealed_total, "sealed product") : "",
    ].filter(Boolean).join(" and ");
    status = `Page ${state.page} of ${pages}${counts ? ` · ${counts}` : ""}`;
  }

  return (
    <ResultsSection heading={heading} busy={sorted.loading} status={status}>
      {query !== null && !state.kind && cardsOnly && <p className="mt-2 text-sm text-slate-600">Rarity, card type and Pokémon type describe cards only, so sealed products aren’t shown.</p>}
      {query !== null && <SortedList sorted={sorted} page={state.page} path={path} heading={heading} state={state}
        href={id => listProductPath(id, state)} turn={turn} firstPage={firstPage} />}
    </ResultsSection>
  );
}

/** A product tile, the same shape as a card's. */
function ProductTile({ product, href }: { product: SealedProduct; href: string }) {
  return (
    <li className="min-w-0">
      <Link href={href} prefetch={false} className={TILE}>
        <CardImage url={product.image_url} alt="" />
        <span className="mt-2.5 block wrap-anywhere text-sm font-semibold"><SealedBadge />{product.name}</span>
        <span className="mt-0.5 block wrap-anywhere text-xs leading-5 text-slate-600">{product.type} · {product.set_name}</span>
        <span className="mt-0.5 block text-sm">{product.market_price === null ? "Price unavailable" : money(product.market_price)}</span>
      </Link>
    </li>
  );
}

function Tiles({ products, state }: { products: SealedProduct[]; state: SealedSearchState }) {
  return (
    <ul className={`mt-5 auto-rows-fr ${RESULTS_GRID}`}>
      {products.map(product => <ProductTile key={product.id} product={product} href={sealedProductPath(product.id, state)} />)}
    </ul>
  );
}

/** Cards and products in turn, each in its own order, until one runs out. */
function inTurn(cards: CardItem[], products: SealedProduct[]) {
  return Array.from({ length: Math.max(cards.length, products.length) }, (_, index) => [cards[index], products[index]] as const);
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What one search of All answered. */
type Answers = {
  query: string; cards?: CardSearchResult; cardError?: ApiError; sealed?: SealedSearchResult; sealedError?: ApiError;
};

/**
 * The results of All: one list of cards and sealed products. Page N is page N of
 * both. It is shown when both have answered. Products are asked for after the
 * cards, so that an ended session is found out once. While the same search is
 * asked again (a retry, or a page shown again) its last answers stay, as these
 * are catalogue results, not portfolio numbers. The session gate still hides
 * them until the session is checked.
 */
function CombinedResults({ state, path, query, cards, heading, turn, firstPage }: ResultsProps) {
  // Rarity, card type and Pokémon type describe cards only.
  const cardsOnly = Boolean(state.rarity || state.category || state.type);
  const settled = query !== null && !cards.loading && cards.error?.status !== 401;
  const [cleared, setCleared] = useState<string | null>(null);
  const next = settled ? query : cleared === query ? cleared : null;
  if (next !== cleared) setCleared(next);
  const wanted = query === null || cardsOnly ? "" : sealedQuery({ q: state.q, set: state.set, type: "", page: state.page });
  const sealed = usePortfolioRequest(next === null ? "" : wanted, loadIfAsked);
  useSignInRedirect(sealed.error, path);

  const found = !sealed.error && sealed.data?.query === wanted ? sealed.data.data : undefined;
  const answered = query !== null && !cards.loading && (!wanted || (!sealed.loading && Boolean(found || sealed.error)));
  const now: Answers | undefined = answered ? {
    query, cards: cards.data, cardError: cards.error,
    sealed: wanted ? found : undefined, sealedError: wanted ? sealed.error : undefined,
  } : undefined;
  const [kept, setKept] = useState<Answers>();
  const fields = ["query", "cards", "cardError", "sealed", "sealedError"] as const;
  if (now && fields.some(field => now[field] !== kept?.[field])) setKept(now);
  const ended = [cards.error, sealed.error].some(error => error?.status === 401);
  // Only ever the answers to the search in the address.
  const shown = now ?? (!ended && kept?.query === query ? kept : undefined);
  const data = shown?.cards;
  const products = shown?.sealed;
  const page = state.page;
  const items = inTurn(data?.cards ?? [], products?.products ?? []);
  const sealedTotal = products?.total ?? 0;
  const sealedPages = products ? Math.ceil(sealedTotal / products.page_size) : 0;
  const cardPages = !data ? 0 : data.total === null ? null : Math.ceil(data.total / data.page_size);
  const longest = cardPages === null ? null : Math.max(1, cardPages, sealedPages);
  // With one source failed the other may end before this page: never "page 3 of 1".
  const pages = longest !== null && page <= longest ? longest : null;
  const more = Boolean(data?.has_more) || page < sealedPages;
  // Nothing on this page, whether it is past the end or a source failed.
  const beyond = Boolean(shown) && items.length === 0 && page > 1;

  let status = "";
  if (query === null) status = "Enter at least 2 characters or choose a filter to search.";
  else if (cards.loading) status = "Searching cards…";
  else if (!answered) status = "Searching sealed products…";
  else if (beyond) {
    status = shown?.cardError ? (products ? `No sealed products on page ${page}.` : "") :
      shown?.sealedError ? `No cards on page ${page}.` : `There are no results on page ${page}.`;
  }
  else if (data && items.length === 0 && !sealedTotal) status = data.incomplete ? "No saved cards match your search." : "No cards match your search.";
  else if (data || sealedTotal) {
    const counts = [
      data && data.total !== null && (data.total > 0 || !sealedTotal) ? counted(data.total, "card") : "",
      sealedTotal ? counted(sealedTotal, "sealed product") : "",
    ].filter(Boolean).join(" and ");
    status = `Page ${page}${pages === null ? "" : ` of ${pages}`}${counts ? ` · ${counts}` : ""}`;
  }
  /** A retry button disappears once used, so focus moves to the heading. */
  const retry = (again: () => void) => () => { heading.current?.focus(); again(); };

  return (
    <ResultsSection heading={heading} busy={query !== null && !answered} status={status}>
      {query !== null && cardsOnly && <p className="mt-2 text-sm text-slate-600">Rarity, card type and Pokémon type describe cards only, so sealed products aren’t shown.</p>}
      {shown?.cardError && <CardFailure error={shown.cardError} path={path} retry={retry(cards.retry)} />}
      {shown?.sealedError && (
        <div role="alert" className={`mt-4 ${errorClass}`}>
          <p>We couldn’t load sealed products.</p>
          <button type="button" onClick={retry(sealed.reload)} className={`mt-2 ${linkClass}`}>Try again<span className="sr-only"> for sealed products</span></button>
        </div>
      )}
      {data && <CardWarning data={data} retry={retry(cards.retry)} />}
      {products && !products.first_download_complete && <p role="status" className={`mt-4 ${warningClass}`}>{STILL_DOWNLOADING}</p>}
      {beyond && <button type="button" onClick={firstPage} className={`mt-4 ${secondaryButton}`}>Go to page 1</button>}
      {items.length > 0 && (
        // Equal rows, so that a card and a product are the same size.
        <ul className={`${RESULTS_GRID}${products?.products.length ? " auto-rows-fr" : ""}`}>
          {items.map(([card, product]) => (
            <Fragment key={`${card?.id} ${product?.id}`}>
              {card && <CardTile card={card} state={state} />}
              {product && <ProductTile product={product} href={listProductPath(product.id, state)} />}
            </Fragment>
          ))}
        </ul>
      )}
      {shown && !beyond && (page > 1 || more) && <ResultPages page={page} pages={pages} more={more} turn={turn} />}
    </ResultsSection>
  );
}

type LastSealed = { query: string; data: SealedSearchResult };

/** ``last`` and ``keep`` hold the list on screen for when this view is mounted again. */
function SealedSearch({ last, keep }: { last: LastSealed | undefined; keep: (last: LastSealed) => void }) {
  const state = parseSealedSearch(useSearchParams());
  const path = sealedSearchPath(state);
  const query = sealedQuery(state);
  const sorted = useContext(SortedSearch);
  // With a sort the products are asked for above, with the sort.
  const results = usePortfolioRequest(state.sort ? "" : query, state.sort ? loadIfAsked : load);
  const filters = usePortfolioRequest("filters", loadFilters);
  useSignInRedirect([results.error, filters.error, state.sort ? sorted.error : undefined]
    .find(error => error?.status === 401), path);
  const [draft, setDraft] = useState(state.q);
  const [shownText, setShownText] = useState(state.q);
  const [sentText, setSentText] = useState<string | null>(null);
  if (shownText !== state.q) {
    // Back and Forward put the address bar's text in the box.
    setShownText(state.q);
    setSentText(null);
    if (state.q !== sentText) setDraft(state.q);
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const [textId, setId, typeId] = [useId(), useId(), useId()];
  const latest = () => parseSealedSearch(address());
  function go(change: Partial<SealedSearchState>) {
    const current = latest();
    const next = { ...current, q: parseSealedSearch({ q: draft }).q, page: 1, ...change };
    if (sealedSearchPath(next) === sealedSearchPath(current)) return current.sort ? sorted.reload() : results.reload();
    if (next.q !== current.q) {
      setDraft(next.q);
      setSentText(next.q);
    }
    window.history.pushState(null, "", sealedSearchPath(next));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    go({});
  }
  function clear() {
    setDraft("");
    go({ q: "", set: "", type: "", sort: undefined });
  }
  function turn(page: number) {
    go({ q: latest().q, page });
    heading.current?.focus();
  }

  const current = !results.error && results.data?.query === query ? results.data.data : undefined;
  // Shown while the same search is asked again, so that Back keeps the scroll position.
  useEffect(() => { if (current) keep({ query, data: current }); }, [current, query, keep]);
  const data = state.sort ? undefined : current ?? (!results.error && last?.query === query ? last.data : undefined);
  const lists = filters.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const answer = state.sort ? sorted.data : data;
  const shownPages = answer ? Math.max(1, Math.ceil(answer.total / answer.page_size)) : 1;
  const status = (state.sort ? sorted.error : results.error) ? "" : !answer ? "Searching sealed products…" :
    answer.total === 0 ? (state.q || state.set || state.type ? "No sealed products match your search." : "No sealed products are saved yet.") :
    state.page > shownPages ? `There are no results on page ${state.page}.` :
    `Page ${state.page} of ${shownPages} · ${answer.total} ${answer.total === 1 ? "product" : "products"}`;
  return (
    <>
      <p className={eyebrowClass}>SEALED CATALOGUE</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Browse sealed products</h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">Packs, boxes, tins, collections and decks. Prices are in USD and update daily.</p>
      <form role="search" aria-label="Sealed products" onSubmit={submit} className="mt-7 grid items-end gap-4 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-4">
        <div className="min-w-0">
          <label htmlFor={textId} className="text-sm font-medium">Product or set name</label>
          <input id={textId} type="search" value={draft} maxLength={100} autoComplete="off" enterKeyHint="search" onChange={event => setDraft(event.target.value)} className={fieldClass} />
        </div>
        <div className="min-w-0">
          <label htmlFor={setId} className="text-sm font-medium">Sealed set</label>
          <select id={setId} value={state.set} onChange={event => go({ set: event.target.value })} className={fieldClass}>
            <option value="">All sets</option>
            {state.set && !lists?.sets.some(set => set.id === state.set) && <option value={state.set}>Selected set</option>}
            {lists?.sets.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor={typeId} className="text-sm font-medium">Product type</label>
          <select id={typeId} value={state.type} onChange={event => go({ type: event.target.value })} className={fieldClass}>
            <option value="">All types</option>
            {state.type && !lists?.types.includes(state.type) && <option value={state.type}>{state.type}</option>}
            {lists?.types.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </div>
        <SortChoice value={state.sort} options={["price_desc", "price_asc", "name"]}
          onChange={sort => go({ sort: sort as SealedSearchState["sort"] })} />
        <div className="flex flex-wrap gap-3 sm:col-span-2 lg:col-span-4">
          <button type="submit" className={primaryButton}>Search</button>
          <button type="button" onClick={clear} className={secondaryButton}>Clear</button>
        </div>
      </form>
      {filters.error && <p role="status" className="mt-3 text-sm text-amber-900">We couldn’t load sets and types. You can still search.{" "}
        <button type="button" onClick={filters.reload} className={linkClass}>Retry filters</button></p>}

      <section aria-label="Sealed results" aria-busy={state.sort ? sorted.loading : results.loading} className="mt-8">
        <h2 ref={heading} tabIndex={-1} className="rounded text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Results</h2>
        <p role="status" data-testid="sealed-status" className="mt-2 text-sm text-slate-600">{status}</p>
        {data && !data.first_download_complete && <p role="status" className={`mt-3 ${warningClass}`}>{STILL_DOWNLOADING}</p>}
        {results.error && <LoadError what="sealed products" error={results.error} returnTo={path} retry={() => { heading.current?.focus(); results.reload(); }} />}
        {data && data.products.length > 0 && <Tiles products={data.products} state={state} />}
        {data && data.total > 0 && <Pager page={state.page} pages={pages} turn={turn} />}
        {state.sort && <SortedList sorted={sorted} page={state.page} path={path} heading={heading}
          href={id => sealedProductPath(id, state)} turn={turn} firstPage={() => turn(1)} />}
      </section>
    </>
  );
}

/** All is one list of cards and sealed products; Cards is the card search itself. */
export function Catalog() {
  const params = useSearchParams();
  const asked = params.get("kind");
  const kind: Kind | undefined = asked === "card" || asked === "sealed" ? asked : undefined;
  // Held here: a hidden page reads the next page's address, which for a product has
  // no view, so the Sealed search is mounted afresh when Back returns to it.
  const [sealed, setSealed] = useState<LastSealed>();
  const sorted = useSorted(sortedQuery(new URLSearchParams(params.toString()), kind === "sealed"));
  const { sort } = parseSearch(params);
  // The text searched for carries over; each view's own filters do not.
  function choose(next: Kind | undefined) {
    const { q, sort: chosen } = parseSearch(address());
    window.history.pushState(null, "", next === "sealed" ?
      sealedSearchPath({ q, set: "", type: "", page: 1, ...(chosen && chosen !== "number" ? { sort: chosen } : {}) }) :
      searchPath({ ...parseSearch({ q }), ...(next ? { kind: next } : {}), ...(chosen ? { sort: chosen } : {}) }));
  }
  return (
    <SortedSearch.Provider value={sorted}>
      <div className="mb-8 -mt-6"><KindSwitch value={kind} choose={choose} /></div>
      {kind === "sealed" ? <SealedSearch last={sealed} keep={setSealed} /> :
        <CardSearch Results={sort ? SortedResults : kind ? undefined : CombinedResults}
          again={sorted.reload} source={sorted.data?.data_source} />}
    </SortedSearch.Provider>
  );
}
