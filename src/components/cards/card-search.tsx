"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useId, useRef, useState, type ComponentType, type FormEvent, type ReactNode, type Ref, type RefObject } from "react";
import { getCardFilters, getCardSets, searchCards, type CardItem, type CardSearchResult, type CardSet } from "../../lib/api/cards";
import { ApiError } from "../../lib/api/errors";
import {
  EMPTY_SEARCH, MAX_PAGE, SORTS, canSearch, cardPath, parseSearch, searchPath, searchQuery,
  type CardSearchState, type Sort,
} from "../../lib/cards/search";
import { money } from "../../lib/portfolio/format";
import { CardImage } from "./card-image";
import { cardErrorMessage, useCardRequest, useSignInRedirect } from "./use-card-request";
import {
  NOT_AFFILIATED, errorClass, eyebrowClass, fieldClass, linkClass, primaryButton, secondaryButton, warningClass,
} from "./styles";

const loadSets = (_: string, options: { signal: AbortSignal }) => getCardSets(options);
const loadFilters = (_: string, options: { signal: AbortSignal }) => getCardFilters(options);

export function bySeries(sets: CardSet[]): [string, CardSet[]][] {
  const groups = new Map<string, CardSet[]>();
  for (const set of sets) {
    const series = set.series ?? "Other sets";
    groups.set(series, [...(groups.get(series) ?? []), set]);
  }
  return [...groups];
}

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function Choice({ label, value, options, all, onChange, ref }: {
  label: string; value: string; options: string[]; all: string; onChange: (value: string) => void;
  ref?: Ref<HTMLSelectElement>;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <select ref={ref} id={id} value={value} onChange={event => onChange(event.target.value)} className={fieldClass}>
        <option value="">{all}</option>
        {/* Keep the address bar's choice visible while the list loads or if it failed. */}
        {value && !options.includes(value) && <option value={value}>{value}</option>}
        {options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>
    </div>
  );
}

/** "Sort by", beside the filters of each search. */
export function SortChoice({ value, options, onChange }: {
  value: Sort | undefined; options: Sort[]; onChange: (sort: Sort | undefined) => void;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium">Sort by</label>
      <select id={id} value={value ?? ""} onChange={event => onChange((event.target.value || undefined) as Sort | undefined)} className={fieldClass}>
        <option value="">Best match</option>
        {options.map(option => <option key={option} value={option}>{SORTS[option]}</option>)}
      </select>
    </div>
  );
}

type CardAnswer = ReturnType<typeof useCardRequest<CardSearchResult>>;

/** What a replacement for the card results is given; see ``Results`` of CardSearch. */
export type ResultsProps = {
  state: CardSearchState; path: string; query: string | null; cards: CardAnswer;
  heading: RefObject<HTMLHeadingElement | null>; turn: (step: number) => void; firstPage: () => void;
};

export const RESULTS_GRID = "mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-6";
export const TILE = "block h-full rounded-xl border border-slate-200 bg-white p-2.5 hover:border-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700";

export function ResultsSection({ heading, busy, status, children }: {
  heading: RefObject<HTMLHeadingElement | null>; busy: boolean; status: string; children: ReactNode;
}) {
  return (
    <section aria-label="Search results" aria-busy={busy} className="mt-8">
      <h2 ref={heading} tabIndex={-1} className="rounded text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Results</h2>
      <p role="status" data-testid="search-status" className="mt-2 text-sm text-slate-600">{status}</p>
      {children}
    </section>
  );
}

export function CardFailure({ error, path, retry }: { error: ApiError; path: string; retry: () => void }) {
  return (
    <div role="alert" className={`mt-4 ${errorClass}`}>
      <p>{cardErrorMessage(error)}</p>
      {error.status === 401 ?
        <Link href={`/login?${new URLSearchParams({ next: path })}`} prefetch={false} className={linkClass}>Sign in</Link> :
        error.status !== 422 && <button type="button" onClick={retry} className={`mt-2 ${linkClass}`}>Try again</button>}
    </div>
  );
}

export const MORE_SETS = "More sets match your words than are shown. Choose a set to see the rest.";

export function CardWarning({ data, retry }: {
  data: Pick<CardSearchResult, "stale" | "incomplete" | "more_sets">; retry: () => void;
}) {
  const more = data.more_sets && <p role="status" className="mt-4 text-sm text-slate-600">{MORE_SETS}</p>;
  if (!data.stale && !data.incomplete) return more || null;
  return (
    <>
      {more}
      <div role="status" className={`mt-4 ${warningClass}`}>
        {data.stale && <p>These results may be out of date.</p>}
        {data.incomplete && <p>The card service couldn’t complete this search, so some matches may be missing.</p>}
        <button type="button" onClick={retry} className={`mt-2 ${linkClass}`}>Search again</button>
      </div>
    </>
  );
}

export function CardTile({ card, state }: { card: CardItem; state: CardSearchState }) {
  return (
    <li className="min-w-0">
      <Link href={cardPath(card.id, state)} prefetch={false} className={TILE}>
        <CardImage url={card.image_url} alt="" />
        <span className="mt-2.5 block break-words text-sm font-semibold">{card.name}</span>
        <span className="mt-0.5 block break-words text-xs leading-5 text-slate-600">{card.set_name} · #{card.number}</span>
        <span className="mt-0.5 block text-sm">{card.price === undefined ? "Price unavailable" : `${card.price_from ? "From " : ""}${money(card.price)}`}</span>
      </Link>
    </li>
  );
}

export function ResultPages({ page, pages, more, turn }: { page: number; pages: number | null; more: boolean; turn: (step: number) => void }) {
  return (
    <nav aria-label="Pagination" className="mt-7 flex flex-wrap items-center justify-center gap-4">
      <button type="button" disabled={page <= 1} onClick={() => turn(-1)} className={secondaryButton}>Previous</button>
      <p className="text-sm text-slate-700">Page {page}{pages === null ? "" : ` of ${pages}`}</p>
      <button type="button" disabled={!more || page >= MAX_PAGE} onClick={() => turn(1)} className={secondaryButton}>Next</button>
    </nav>
  );
}

/**
 * ``Results`` takes the place of the card results, to show them with something else.
 * A sorted search is asked for by ``Results``, which ``again`` repeats and which
 * names the card data's source.
 */
export function CardSearch({ Results, again, source }: {
  Results?: ComponentType<ResultsProps>; again?: () => void; source?: string | null;
} = {}) {
  const state = parseSearch(useSearchParams());
  const path = searchPath(state);
  const query = canSearch(state) ? searchQuery(state) : null;
  const results = useCardRequest(state.sort ? null : query, searchCards);
  const sets = useCardRequest("sets", loadSets);
  const filters = useCardRequest("filters", loadFilters);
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
  const [setSearch, setSetSearch] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const setSelect = useRef<HTMLSelectElement>(null);
  const raritySelect = useRef<HTMLSelectElement>(null);
  const [dataSource, setDataSource] = useState<string | null>(null);
  const textId = useId();
  const textHint = useId();
  const setSearchId = useId();
  const setId = useId();
  const signedOut = [results.error, sets.error, filters.error].find(error => error?.status === 401);
  useSignInRedirect(signedOut, path);

  /**
   * The address bar is the search state; pushState updates it without a server round trip.
   * The page renders it a moment later, so actions read the address, never ``state``.
   */
  const latest = () => parseSearch(new URLSearchParams(window.location.search));
  function go(next: CardSearchState) {
    const current = latest();
    if (searchPath(next) === searchPath(current)) {
      // Repeat the search on screen; one that has not rendered yet is already on its way.
      if (searchPath(current) === path) (current.sort ? again : results.retry)?.();
      return;
    }
    if (next.q !== current.q) {
      setDraft(next.q);
      setSentText(next.q);
    }
    window.history.pushState(null, "", searchPath(next));
  }
  const typed = () => parseSearch({ q: draft }).q;
  const choose = (field: "set" | "rarity" | "category" | "type") => (value: string) =>
    go({ ...latest(), q: typed(), [field]: value, page: 1 });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    go({ ...latest(), q: typed(), page: 1 });
  }
  function clear() {
    setDraft("");
    setSetSearch("");
    const { kind } = latest();
    const empty = { ...EMPTY_SEARCH, ...(kind ? { kind } : {}) };
    if (searchPath(latest()) !== searchPath(empty)) go(empty);
  }
  function turn(step: number) {
    const current = latest();
    go({ ...current, page: Math.min(MAX_PAGE, Math.max(1, current.page + step)) });
    heading.current?.focus();
  }
  function firstPage() {
    go({ ...latest(), page: 1 });
    heading.current?.focus();
  }
  /** A retry button disappears once used, so focus moves to something that stays. */
  function retry(again: () => void, keep: { current: HTMLElement | null }) {
    keep.current?.focus();
    again();
  }

  const allSets = sets.data?.sets ?? [];
  const needle = fold(setSearch.trim());
  const shownSets = allSets.filter(set =>
    set.id === state.set || fold(`${set.name} ${set.series ?? ""}`).includes(needle));
  const data = results.data;
  const named = source ?? data?.data_source;
  if (named && named !== dataSource) setDataSource(named);
  const pages = data && data.total !== null ? Math.max(1, Math.ceil(data.total / data.page_size)) : null;
  const beyond = data && data.cards.length === 0 && state.page > 1;

  let status = "";
  if (query === null) status = "Enter at least 2 characters or choose a filter to search.";
  else if (results.loading) status = "Searching cards…";
  else if (data && beyond) status = `There are no results on page ${state.page}.`;
  else if (data && data.cards.length === 0) status = data.incomplete ? "No saved cards match your search." : "No cards match your search.";
  else if (data) {
    status = `Page ${state.page}${pages === null ? "" : ` of ${pages}`}`;
    if (data.total !== null) status += ` · ${data.total} ${data.total === 1 ? "card" : "cards"}`;
  }

  const listProblem = (label: string, request: { error?: ApiError; loading: boolean; retry: () => void; data?: { stale: boolean; incomplete: boolean } },
    field: { current: HTMLElement | null }) => {
    if (request.loading) return <p role="status" className="text-sm leading-5 text-slate-600">Loading {label}…</p>;
    const message = request.error ? `We couldn’t load ${label}. You can still search.` :
      request.data?.incomplete ? `Some ${label} information is unavailable.` :
      request.data?.stale ? `The ${label} list may be out of date.` : null;
    if (!message) return null;
    return (
      <p role="status" className="text-sm leading-6 text-amber-900">
        {message}{" "}
        <button type="button" onClick={() => retry(request.retry, field)} className={linkClass}>Retry {label}</button>
      </p>
    );
  };

  return (
    <>
      <p className={eyebrowClass}>CARD CATALOGUE</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Browse cards</h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">Search English cards by name, or narrow them down with filters.</p>

      <form role="search" aria-label="Cards" onSubmit={submit} className="mt-7 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <div>
          <label htmlFor={textId} className="text-sm font-medium">Card name</label>
          <input id={textId} type="search" name="q" value={draft} maxLength={100} autoComplete="off" enterKeyHint="search"
            aria-describedby={textHint} onChange={event => setDraft(event.target.value)} className={fieldClass} />
          <p id={textHint} className="mt-1.5 text-xs text-slate-500">Card or set name, at least 2 characters, or choose a filter.</p>
        </div>
        <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor={setSearchId} className="text-sm font-medium">Find a set</label>
            <input id={setSearchId} type="text" value={setSearch} autoComplete="off" onChange={event => setSetSearch(event.target.value)}
              // Enter narrows the list; it must not submit the card search.
              onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} className={fieldClass} />
            {needle && <p role="status" className="mt-1 text-xs text-slate-600">{shownSets.filter(set => fold(`${set.name} ${set.series ?? ""}`).includes(needle)).length} matching sets</p>}
          </div>
          <div className="min-w-0">
            <label htmlFor={setId} className="text-sm font-medium">Set</label>
            <select ref={setSelect} id={setId} value={state.set} onChange={event => choose("set")(event.target.value)} className={fieldClass}>
              <option value="">All sets</option>
              {state.set && !allSets.some(set => set.id === state.set) && <option value={state.set}>Selected set</option>}
              {bySeries(shownSets).map(([series, members]) => (
                <optgroup key={series} label={series}>
                  {members.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
                </optgroup>
              ))}
            </select>
          </div>
          <Choice ref={raritySelect} label="Rarity" all="All rarities" value={state.rarity} options={filters.data?.rarities ?? []} onChange={choose("rarity")} />
          <Choice label="Card type" all="All card types" value={state.category} options={filters.data?.categories ?? []} onChange={choose("category")} />
          <Choice label="Pokémon type" all="All Pokémon types" value={state.type} options={filters.data?.types ?? []} onChange={choose("type")} />
          <SortChoice value={state.sort} options={Object.keys(SORTS) as Sort[]}
            onChange={sort => go({ ...latest(), q: typed(), page: 1, sort })} />
        </div>
        {/* One line stays reserved, so the page does not move when loading ends. */}
        <div className="flex min-h-5 flex-wrap gap-x-4">
          {listProblem("sets", sets, setSelect)}
          {listProblem("filters", filters, raritySelect)}
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="submit" className={primaryButton}>Search</button>
          <button type="button" onClick={clear} className={secondaryButton}>Clear</button>
        </div>
      </form>

      {Results ?
        <Results state={state} path={path} query={query} cards={results} heading={heading} turn={turn} firstPage={firstPage} /> : (
        <ResultsSection heading={heading} busy={results.loading} status={status}>
          {results.error && <CardFailure error={results.error} path={path} retry={() => retry(results.retry, heading)} />}
          {data && <CardWarning data={data} retry={() => retry(results.retry, heading)} />}
          {beyond && <button type="button" onClick={firstPage} className={`mt-4 ${secondaryButton}`}>Go to page 1</button>}
          {data && data.cards.length > 0 && (
            <ul className={RESULTS_GRID}>
              {data.cards.map(card => <CardTile key={card.id} card={card} state={state} />)}
            </ul>
          )}
          {data && !beyond && (state.page > 1 || data.has_more) && <ResultPages page={state.page} pages={pages} more={data.has_more} turn={turn} />}
        </ResultsSection>
      )}
      <p className="mt-10 border-t border-slate-200 pt-5 text-xs leading-5 text-slate-600">Card data and images come from {dataSource ?? "an external service"}. {NOT_AFFILIATED}</p>
    </>
  );
}
