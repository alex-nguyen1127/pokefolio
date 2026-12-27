"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CardItem, CardSearchResult } from "../../lib/api/cards";
import type { ApiError } from "../../lib/api/errors";
import { getSealedFilters, searchSealed, type SealedProduct, type SealedSearchResult } from "../../lib/api/sealed";
import { parseSearch, searchPath } from "../../lib/cards/search";
import { money } from "../../lib/portfolio/format";
import type { Kind } from "../../lib/portfolio/view";
import {
  listProductPath, parseSealedSearch, sealedProductPath, sealedQuery, sealedSearchPath, type SealedSearchState,
} from "../../lib/sealed/search";
import { CardImage } from "../cards/card-image";
import {
  CardFailure, CardSearch, CardTile, CardWarning, RESULTS_GRID, ResultPages, ResultsSection, TILE, type ResultsProps,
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
  const results = usePortfolioRequest(query, load);
  const filters = usePortfolioRequest("filters", loadFilters);
  useSignInRedirect([results.error, filters.error].find(error => error?.status === 401), path);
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
    if (sealedSearchPath(next) === sealedSearchPath(current)) return results.reload();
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
    go({ q: "", set: "", type: "" });
  }
  function turn(page: number) {
    go({ q: latest().q, page });
    heading.current?.focus();
  }

  const current = !results.error && results.data?.query === query ? results.data.data : undefined;
  // Shown while the same search is asked again, so that Back keeps the scroll position.
  useEffect(() => { if (current) keep({ query, data: current }); }, [current, query, keep]);
  const data = current ?? (!results.error && last?.query === query ? last.data : undefined);
  const lists = filters.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const status = results.error ? "" : !data ? "Searching sealed products…" :
    data.total === 0 ? (state.q || state.set || state.type ? "No sealed products match your search." : "No sealed products are saved yet.") :
    state.page > pages ? `There are no results on page ${state.page}.` :
    `Page ${state.page} of ${pages} · ${data.total} ${data.total === 1 ? "product" : "products"}`;
  return (
    <>
      <p className={eyebrowClass}>SEALED CATALOGUE</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Browse sealed products</h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">Packs, boxes, tins, collections and decks. Prices are in USD and update daily.</p>
      <form role="search" aria-label="Sealed products" onSubmit={submit} className="mt-7 grid items-end gap-4 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-3 sm:p-6">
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
        <div className="flex flex-wrap gap-3 sm:col-span-3">
          <button type="submit" className={primaryButton}>Search</button>
          <button type="button" onClick={clear} className={secondaryButton}>Clear</button>
        </div>
      </form>
      {filters.error && <p role="status" className="mt-3 text-sm text-amber-900">We couldn’t load sets and types. You can still search.{" "}
        <button type="button" onClick={filters.reload} className={linkClass}>Retry filters</button></p>}

      <section aria-label="Sealed results" aria-busy={results.loading} className="mt-8">
        <h2 ref={heading} tabIndex={-1} className="rounded text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Results</h2>
        <p role="status" data-testid="sealed-status" className="mt-2 text-sm text-slate-600">{status}</p>
        {data && !data.first_download_complete && <p role="status" className={`mt-3 ${warningClass}`}>{STILL_DOWNLOADING}</p>}
        {results.error && <LoadError what="sealed products" error={results.error} returnTo={path} retry={() => { heading.current?.focus(); results.reload(); }} />}
        {data && data.products.length > 0 && <Tiles products={data.products} state={state} />}
        {data && data.total > 0 && <Pager page={state.page} pages={pages} turn={turn} />}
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
  // The text searched for carries over; each view's own filters do not.
  function choose(next: Kind | undefined) {
    const { q } = parseSearch(address());
    window.history.pushState(null, "", next === "sealed" ? sealedSearchPath({ q, set: "", type: "", page: 1 }) :
      searchPath({ ...parseSearch({ q }), ...(next ? { kind: next } : {}) }));
  }
  return (
    <>
      <div className="mb-8 -mt-6"><KindSwitch value={kind} choose={choose} /></div>
      {kind === "sealed" ? <SealedSearch last={sealed} keep={setSealed} /> :
        <CardSearch Results={kind ? undefined : CombinedResults} />}
    </>
  );
}
