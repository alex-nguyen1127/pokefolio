"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { getSealedFilters, searchSealed, type SealedProduct } from "../../lib/api/sealed";
import { parseSearch, searchPath } from "../../lib/cards/search";
import { money } from "../../lib/portfolio/format";
import type { Kind } from "../../lib/portfolio/view";
import {
  parseSealedSearch, sealedProductPath, sealedQuery, sealedSearchPath, type SealedSearchState,
} from "../../lib/sealed/search";
import { CardImage } from "../cards/card-image";
import { CardSearch } from "../cards/card-search";
import { useSignInRedirect } from "../cards/use-card-request";
import { eyebrowClass, fieldClass, linkClass, primaryButton, secondaryButton, warningClass } from "../cards/styles";
import { KindSwitch, LoadError, Pager } from "../portfolio/shared";
import { usePortfolioRequest } from "../portfolio/use-portfolio-request";

const PREVIEW = 4;
const STILL_DOWNLOADING = "The first download of sealed products isn’t finished, so some may be missing.";

/** The answer keeps its query, so one search is never shown as another's. */
const load = (query: string, options: { signal: AbortSignal }) =>
  searchSealed(query, options).then(data => ({ query, data }));
const loadFilters = (_: string, options: { signal: AbortSignal }) => getSealedFilters(options);
const address = () => new URLSearchParams(window.location.search);

function Tiles({ products, state }: { products: SealedProduct[]; state: SealedSearchState }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-5 lg:grid-cols-6">
      {products.map(product => (
        <li key={product.id} className="min-w-0">
          <Link href={sealedProductPath(product.id, state)} prefetch={false}
            className="block h-full min-h-60 rounded-xl border border-slate-200 bg-white p-2.5 hover:border-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
            <div className="mx-auto w-16"><CardImage url={product.image_url} alt="" /></div>
            <span className="mt-2 line-clamp-2 wrap-anywhere text-sm font-semibold">{product.name}</span>
            <span className="mt-0.5 line-clamp-2 wrap-anywhere text-xs leading-5 text-slate-600">{product.type} · {product.set_name}</span>
            <span className="mt-0.5 block text-sm">{product.market_price === null ? "Price unavailable" : money(product.market_price)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The preview's row: small tiles side by side, so that it is short and always as tall. */
function Row({ products, state }: { products: SealedProduct[]; state: SealedSearchState }) {
  return (
    <ul className="flex h-full gap-3 overflow-x-auto">
      {products.map(product => (
        <li key={product.id} className="w-64 min-w-0 shrink-0 lg:w-auto lg:shrink lg:basis-1/4">
          <Link href={sealedProductPath(product.id, state)} prefetch={false}
            className="flex h-full gap-3 overflow-hidden rounded-xl border border-slate-200 bg-white p-2.5 hover:border-emerald-700 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700">
            <span className="block w-14 shrink-0 overflow-hidden"><CardImage url={product.image_url} alt="" /></span>
            <span className="min-w-0 wrap-anywhere">
              <span className="line-clamp-2 text-sm font-semibold">{product.name}</span>
              <span className="line-clamp-1 text-xs leading-5 text-slate-600">{product.type} · {product.set_name}</span>
              <span className="block text-sm">{product.market_price === null ? "Price unavailable" : money(product.market_price)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Up to four matches above the card results. It is as tall loading, found, empty or
 * failed, so the card results never move. ``returnTo`` is the whole card search.
 */
function Preview({ q, returnTo }: { q: string; returnTo: string }) {
  const state = { q, set: "", type: "", page: 1 };
  const request = usePortfolioRequest(sealedQuery(state), load);
  useSignInRedirect(request.error, returnTo);
  const heading = useRef<HTMLHeadingElement>(null);
  const data = !request.error && request.data?.query === sealedQuery(state) ? request.data.data : undefined;
  function all(event: MouseEvent) {
    event.preventDefault();
    window.history.pushState(null, "", sealedSearchPath(state));
  }
  const status = request.error ? "" : !data ? "Searching sealed products…" :
    data.total === 0 ? (q ? "No sealed products match your search." : "No sealed products are saved yet.") :
    `${data.total} ${data.total === 1 ? "sealed product" : "sealed products"}${q ? " match" : ", newest first"}`;
  return (
    <section aria-label="Sealed products" aria-busy={request.loading} className="mt-8">
      <h2 ref={heading} tabIndex={-1} className="rounded text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Sealed products</h2>
      <div className="mt-2 flex h-10 items-center justify-between gap-4 text-sm leading-5 text-slate-600">
        <p role="status" data-testid="sealed-preview-status" className="min-w-0">{status}{data && !data.first_download_complete && " Still downloading."}</p>
        {data && data.total > 0 && <a href={sealedSearchPath(state)} onClick={all} className={`shrink-0 ${linkClass}`}>See all<span className="sr-only"> sealed products</span></a>}
      </div>
      <div className="mt-3 h-28">
        {request.error ? (
          <div role="alert" className="flex h-full flex-col items-start justify-center rounded-xl border border-red-200 bg-red-50 px-4 text-sm leading-5 text-red-800">
            <p>We couldn’t load sealed products.</p>
            {request.error.status === 401 ?
              <Link href={`/login?${new URLSearchParams({ next: returnTo })}`} prefetch={false} className={linkClass}>Sign in</Link> :
              <button type="button" onClick={() => { heading.current?.focus(); request.reload(); }} className={`mt-2 ${linkClass}`}>Try again</button>}
          </div>
        ) : data && data.total > 0 ? <Row products={data.products.slice(0, PREVIEW)} state={state} /> : (
          <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-slate-300 px-4 text-center text-sm text-slate-600">
            {!data ? "Loading…" : data.first_download_complete ? "No sealed products to show here." : STILL_DOWNLOADING}
          </div>
        )}
      </div>
    </section>
  );
}

function SealedSearch() {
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

  const data = !results.error && results.data?.query === query ? results.data.data : undefined;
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
        {results.error && <LoadError error={results.error} returnTo={path} retry={() => { heading.current?.focus(); results.reload(); }} />}
        {data && data.products.length > 0 && <div className="mt-5"><Tiles products={data.products} state={state} /></div>}
        {data && data.total > 0 && <Pager page={state.page} pages={pages} turn={turn} />}
      </section>
    </>
  );
}

/** Cards and sealed products on one page. The card search itself is unchanged. */
export function Catalog() {
  const params = useSearchParams();
  const asked = params.get("kind");
  const kind: Kind | undefined = asked === "card" || asked === "sealed" ? asked : undefined;
  // The text searched for carries over; each view's own filters do not.
  function choose(next: Kind | undefined) {
    const { q } = parseSearch(address());
    window.history.pushState(null, "", next === "sealed" ? sealedSearchPath({ q, set: "", type: "", page: 1 }) :
      searchPath({ ...parseSearch({ q }), ...(next ? { kind: next } : {}) }));
  }
  return (
    <>
      <div className="mb-8 -mt-6"><KindSwitch value={kind} choose={choose} /></div>
      {kind === "sealed" ? <SealedSearch /> :
        <CardSearch between={kind ? undefined : <Preview q={parseSearch(params).q} returnTo={searchPath(parseSearch(params))} />} />}
    </>
  );
}
