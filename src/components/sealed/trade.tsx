"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getCard, getCardSets, searchCards, type CardItem } from "../../lib/api/cards";
import { ApiError, type FieldErrors } from "../../lib/api/errors";
import { outcomeUnknown } from "../../lib/api/portfolio";
import { createSealedTransaction, getSealedHolding, type NewSealedTransaction } from "../../lib/api/sealed";
import { EMPTY_SEARCH, MAX_PAGE, canSearch, parseSearch, searchQuery, type CardSearchState } from "../../lib/cards/search";
import { day, localToday, money, printingName } from "../../lib/portfolio/format";
import { HISTORY_PATH, sealedHoldingPath } from "../../lib/portfolio/view";
import { CardImage } from "../cards/card-image";
import { MORE_SETS, bySeries } from "../cards/card-search";
import { cardErrorMessage, useCardRequest, useSignInRedirect } from "../cards/use-card-request";
import { errorClass, fieldClass, linkClass, primaryButton, secondaryButton, warningClass } from "../cards/styles";
import { LoadError, panelClass, useOwnerId } from "../portfolio/shared";
import { usePortfolioRequest } from "../portfolio/use-portfolio-request";

export type TradeType = "BUY" | "SELL" | "OPEN";
/** An opening that pulled cards can be added to. ``number`` tells openings of one day apart. */
export type OpeningRef = { id: string; date: string; number?: number };
/** Opens the pull form; ``control`` gets the focus back when it closes. */
export type AddPulls = (opening: OpeningRef, control: HTMLElement) => void;
type Field = "quantity" | "price_per_unit" | "printing" | "traded_on";

const FIELDS: Field[] = ["printing", "quantity", "price_per_unit", "traded_on"];
const blocked = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";
const focusClass = "rounded text-lg font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700";
const UNSURE = "We couldn’t confirm the save. It may have been saved. Check your history before entering it again.";
const loadSets = (_: string, options: { signal: AbortSignal }) => getCardSets(options);
const LABELS = { BUY: "Buy", SELL: "Sell", OPEN: "Opened" } as const;
const HEADINGS = { BUY: "Record a purchase", SELL: "Record a sale", OPEN: "Record an opening" } as const;

/**
 * One save at a time, never sent twice: the form stays locked while there is no
 * answer, and for good when the answer leaves it unknown whether it was saved.
 */
function useSave(userId: string, form: React.RefObject<HTMLFormElement | null>, saving: (busy: boolean) => void) {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ApiError>();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const unsure = problem !== undefined && outcomeUnknown(problem);
  function show(found: FieldErrors) {
    setErrors(found);
    const first = FIELDS.find(field => found[field]);
    if (first) form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
    return Boolean(first);
  }
  async function send(data: NewSealedTransaction, found: FieldErrors, saved: (id: string) => void, unconfirmed: () => void) {
    if (lock.current || unsure) return;
    setProblem(undefined);
    if (show(found)) return;
    lock.current = true;
    setPending(true);
    saving(true);
    try {
      const answer = await createSealedTransaction(userId, data);
      lock.current = false;
      setPending(false);
      saving(false);
      saved(answer.id);
    } catch (cause) {
      const error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to save");
      setProblem(error);
      show(error.fieldErrors);
      lock.current = false;
      setPending(false);
      saving(false);
      // Show what is really saved now; nothing is sent again.
      if (outcomeUnknown(error)) unconfirmed();
    }
  }
  return { errors, problem, pending, unsure, lock, send, clear: () => { setErrors({}); setProblem(undefined); } };
}

function quantityError(value: string): string[] | undefined {
  return !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2_147_483_647 ? ["Enter a whole number, 1 or more"] : undefined;
}
function priceError(value: string): string[] | undefined {
  return /^\d{1,10}(\.\d{1,2})?$/.test(value) ? undefined : ["Enter a price of 0 or more with at most 2 decimal places"];
}
function dateError(value: string, from?: string): string[] | undefined {
  if (!value) return ["Enter a date"];
  if (value > localToday()) return ["The date can’t be in the future"];
  return from && value < from ? ["A pull can’t be dated before its opening"] : undefined;
}
const found = (errors: Partial<Record<Field, string[] | undefined>>): FieldErrors =>
  Object.fromEntries(Object.entries(errors).filter(([, value]) => value));

function Input({ prefix, field, label, errors, hint, ...input }: {
  prefix: string; field: Field; label: string; errors: FieldErrors; hint?: ReactNode;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = `${prefix}${field}`;
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <input {...input} id={id} name={field} required aria-invalid={errors[field] ? true : undefined}
        aria-describedby={[errors[field] && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined} className={fieldClass} />
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-slate-600">{hint}</p>}
      {errors[field] && <p id={`${id}-error`} className="mt-1 text-sm text-red-800">{errors[field]![0]}</p>}
    </div>
  );
}

/** Save and Cancel. aria-disabled, so that the focused button keeps the focus. */
function Buttons({ pending, unsure, impossible, label, close }: {
  pending: boolean; unsure: boolean; impossible?: boolean; label: string; close: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={impossible} aria-disabled={pending || unsure || undefined} className={`${primaryButton} ${blocked}`}>{pending ? "Saving…" : label}</button>
        <button type="button" onClick={close} aria-disabled={pending || undefined} className={`${secondaryButton} ${blocked}`}>Cancel</button>
      </div>
      <p role="status" className="mt-2 text-sm text-slate-600">{pending ? "Saving. The form stays open until there is an answer." : ""}</p>
    </>
  );
}

function Refusal({ message, unsure, href }: { message: string; unsure: boolean; href: string }) {
  return (
    <div role="alert" className={`mb-3 ${errorClass}`}>
      <p>{message}</p>
      {unsure && <Link href={href} prefetch={false} className={linkClass}>Check your history</Link>}
    </div>
  );
}

function refused(status: number | undefined, conflict: string, missing: string): string {
  return status === 409 ? conflict :
    status === 422 ? "Not saved: check the highlighted fields." :
    status === 401 ? "Not saved: your session has ended. Sign in again." :
    status === 404 ? missing :
    "Not saved: the request was refused. Reload the page and try again.";
}

function TradeForm({ sealedId, name, type, market, returnTo, close, saved, unconfirmed, saving }: {
  sealedId: string; name: string; type: TradeType; market: string | null; returnTo: string; close: () => void;
  saved: (opening?: OpeningRef) => void; unconfirmed: () => void; saving: (busy: boolean) => void;
}) {
  const userId = useOwnerId();
  const load = useCallback(async (id: string, options: { signal: AbortSignal }) => {
    try {
      return await getSealedHolding(userId, id, options);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null; // Never traded.
      throw error;
    }
  }, [userId]);
  const holding = usePortfolioRequest(sealedId, load);
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState("");
  const [date, setDate] = useState(() => localToday());
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const prefix = useId();
  const save = useSave(userId, form, saving);
  useSignInRedirect([holding.error, save.problem].find(error => error?.status === 401), returnTo);
  useEffect(() => { heading.current?.focus(); }, []);
  const owned = holding.data?.holding.quantity ?? 0;
  const nothing = type !== "BUY" && holding.data !== undefined && owned === 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (nothing || holding.data === undefined) return;
    save.send({
      sealed_product_id: sealedId, type, quantity: Number(quantity), traded_on: date,
      ...(type === "OPEN" ? {} : { price_per_unit: price }),
    }, found({
      quantity: quantityError(quantity), price_per_unit: type === "OPEN" ? undefined : priceError(price),
      traded_on: dateError(date),
    }), id => saved(type === "OPEN" ? { id, date } : undefined), unconfirmed);
  }
  const message = !save.problem ? null : save.unsure ? UNSURE :
    refused(save.problem.status, "Not saved: you don’t own enough of this product on that date.", "Not saved: this product no longer exists.");

  return (
    <section aria-labelledby={`${prefix}heading`} className={`mt-4 ${panelClass}`}>
      <h2 ref={heading} tabIndex={-1} id={`${prefix}heading`} className={`wrap-anywhere ${focusClass}`}>{HEADINGS[type]}: {name}</h2>
      {type === "OPEN" && <p className="mt-2 text-sm leading-6 text-slate-700">The cost of what you open counts as spent: it leaves your holdings and is subtracted from realized profit. You can then add the cards you pulled, or add them later.</p>}
      {holding.error && holding.data === undefined ? <LoadError error={holding.error} retry={holding.reload} returnTo={returnTo} /> :
        holding.data === undefined ? <p role="status" className="mt-3 text-sm text-slate-600">Loading form…</p> : (
        <form ref={form} noValidate onSubmit={submit} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Input prefix={prefix} field="quantity" label="Quantity" errors={save.errors} type="number" min={1} step={1} inputMode="numeric"
            value={quantity} onChange={event => setQuantity(event.target.value)} hint={type === "BUY" ? undefined : `${owned} owned`} />
          {type !== "OPEN" && <Input prefix={prefix} field="price_per_unit" label="Price per product (USD)" errors={save.errors} type="text" inputMode="decimal" autoComplete="off"
            value={price} onChange={event => setPrice(event.target.value)} hint={market === null ? "No saved market price." : `Market price: ${money(market)}`} />}
          <Input prefix={prefix} field="traded_on" label="Date" errors={save.errors} type="date" max={localToday()} value={date} onChange={event => setDate(event.target.value)} />
          <div className="sm:col-span-2">
            {nothing && <p role="status" className={`mb-3 ${warningClass}`}>You don’t own any of this product to {type === "OPEN" ? "open" : "sell"}.</p>}
            {message && <Refusal message={message} unsure={save.unsure} href={`${HISTORY_PATH}?kind=sealed`} />}
            <Buttons pending={save.pending} unsure={save.unsure} impossible={nothing} label={type === "OPEN" ? "Save opening" : "Save"} close={() => { if (!save.lock.current) close(); }} />
          </div>
        </form>
      )}
    </section>
  );
}

/** One pulled card: its printing, quantity, price and date. */
function PullFields({ card, opening, back, saved, unconfirmed, saving, returnTo }: {
  card: CardItem; opening: OpeningRef; back: () => void; saved: (summary: string) => void;
  unconfirmed: () => void; saving: (busy: boolean) => void; returnTo: string;
}) {
  const userId = useOwnerId();
  // Printings and the price hint; the form still works without them.
  const detail = useCardRequest(card.id, getCard);
  const [printing, setPrinting] = useState<string | null>(null);
  const [unchosen, setUnchosen] = useState(false);
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState("0.00");
  const [date, setDate] = useState(opening.date);
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const prefix = useId();
  const save = useSave(userId, form, saving);
  useSignInRedirect([detail.error, save.problem].find(error => error?.status === 401), returnTo);
  useEffect(() => { heading.current?.focus(); }, []);
  const prices = (detail.data?.prices ?? []).filter(item => item.currency === "USD");
  const printings = [...new Set(prices.map(item => item.printing))].sort();
  // An old answer without prices says nothing about which printings there are.
  const failed = !detail.loading && (detail.error !== undefined || Boolean(detail.data?.stale && !printings.length));
  // With the printings unknown, saving without one has to be chosen, never assumed.
  const chosen = printing ?? (failed ? null : printings[0] ?? "");
  const market = prices.find(item => item.printing === chosen && item.market !== null)?.market ?? null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (detail.loading) return;
    setUnchosen(chosen === null);
    if (chosen === null) return form.current?.querySelector<HTMLElement>('[name="printing"]')?.focus();
    save.send({
      card_id: card.id, opened_from: opening.id, type: "BUY", quantity: Number(quantity), price_per_unit: price,
      traded_on: date, ...(chosen ? { printing: chosen } : {}),
    }, found({ quantity: quantityError(quantity), price_per_unit: priceError(price), traded_on: dateError(date, opening.date) }),
    () => saved(`${quantity} × ${card.name} (${printingName(chosen || null)}) at ${money(price)} each`), unconfirmed);
  }
  const message = !save.problem ? null : save.unsure ? UNSURE :
    refused(save.problem.status, "Not saved: the request conflicts with your holdings.", "Not saved: this card or opening no longer exists.");

  return (
    <form ref={form} noValidate onSubmit={submit} className="mt-4 grid gap-4 sm:grid-cols-2">
      <h3 ref={heading} tabIndex={-1} className={`sm:col-span-2 wrap-anywhere ${focusClass}`}>{card.name} <span className="text-sm font-normal text-slate-600">{card.set_name} · #{card.number}</span></h3>
      <div>
        <label htmlFor={`${prefix}printing`} className="text-sm font-medium">Printing</label>
        <select id={`${prefix}printing`} name="printing" value={chosen ?? "?"} onChange={event => { setPrinting(event.target.value); setUnchosen(false); }}
          aria-invalid={save.errors.printing || unchosen ? true : undefined} aria-describedby={failed ? `${prefix}failed` : undefined} className={fieldClass}>
          {chosen === null && <option value="?" disabled>Choose a printing</option>}
          {[...printings, ""].map(value => <option key={value} value={value}>{printingName(value || null)}</option>)}
        </select>
        {detail.loading && <p role="status" className="mt-1 text-xs text-slate-600">Loading printings…</p>}
        {save.errors.printing && <p className="mt-1 text-sm text-red-800">{save.errors.printing[0]}</p>}
        {unchosen && <p role="alert" className="mt-1 text-sm text-red-800">Choose a printing, or load the printings again.</p>}
      </div>
      {failed && (
        <div role="alert" id={`${prefix}failed`} className={`sm:col-span-2 ${warningClass}`}>
          <p>We couldn’t load this card’s printings. A card saved without one never gets a market price.</p>
          <button type="button" onClick={() => { heading.current?.focus(); setUnchosen(false); detail.retry(); }} className={linkClass}>Retry printings</button>
        </div>
      )}
      <Input prefix={prefix} field="quantity" label="Quantity" errors={save.errors} type="number" min={1} step={1} inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)} />
      <Input prefix={prefix} field="price_per_unit" label="Price per card (USD)" errors={save.errors} type="text" inputMode="decimal" autoComplete="off"
        value={price} onChange={event => setPrice(event.target.value)} hint={market === null ? "No saved market price for this printing." : `Market price: ${money(market)}`} />
      <Input prefix={prefix} field="traded_on" label="Date" errors={save.errors} type="date" min={opening.date} max={localToday()} value={date} onChange={event => setDate(event.target.value)} />
      <div className="sm:col-span-2">
        {message && <Refusal message={message} unsure={save.unsure} href={HISTORY_PATH} />}
        <Buttons pending={save.pending} unsure={save.unsure} label="Save pulled card" close={() => { if (!save.lock.current) back(); }} />
      </div>
    </form>
  );
}

/** Finds cards and adds them to one opening, one save at a time. */
function PullForm({ opening, returnTo, close, changed, saving }: {
  opening: OpeningRef; returnTo: string; close: () => void; changed: () => void; saving: (busy: boolean) => void;
}) {
  const [draft, setDraft] = useState("");
  const [set, setSet] = useState("");
  /** The search on screen; null until there is one to make. */
  const [asked, setAsked] = useState<CardSearchState | null>(null);
  const [card, setCard] = useState<CardItem | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  // After an unconfirmed save no other card is chosen here: it could be the same one again.
  const [unsure, setUnsure] = useState(false);
  const busy = useRef(false);
  const results = useCardRequest(asked && searchQuery(asked), searchCards);
  const sets = useCardRequest("sets", loadSets);
  useSignInRedirect([results.error, sets.error].find(error => error?.status === 401), returnTo);
  const heading = useRef<HTMLHeadingElement>(null);
  const matches = useRef<HTMLParagraphElement>(null);
  const prefix = useId();
  useEffect(() => { heading.current?.focus(); }, []);
  function find(set: string) {
    const state = { ...EMPTY_SEARCH, q: parseSearch({ q: draft }).q, set };
    if (!canSearch(state)) return setAsked(null);
    if (asked && searchQuery(state) === searchQuery(asked)) results.retry();
    else setAsked(state);
  }
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy.current) find(set);
  }
  function choose(value: string) {
    setSet(value);
    find(value);
  }
  function turn(page: number) {
    setAsked(state => state && { ...state, page });
    matches.current?.focus();
  }
  const data = results.data;
  const cards = data?.cards;
  const page = asked?.page ?? 1;
  const pages = data && data.total !== null ? Math.max(1, Math.ceil(data.total / data.page_size)) : null;
  const status = asked === null ? "Enter at least 2 characters of the card’s name, or choose a set." :
    results.loading ? "Searching cards…" : !data ? "" : data.cards.length === 0 ? "No cards match your search." :
    `Page ${page}${pages === null ? "" : ` of ${pages}`}${data.total === null ? "" : ` · ${data.total} ${data.total === 1 ? "card" : "cards"}`}`;
  return (
    <section aria-labelledby={`${prefix}heading`} className={`mt-4 ${panelClass}`}>
      <h2 ref={heading} tabIndex={-1} id={`${prefix}heading`} className={focusClass}>Add the cards you pulled</h2>
      <p className="mt-2 text-sm leading-6 text-slate-700">{opening.number ? `Opening ${opening.number}, opened` : "Opened"} {day(opening.date)}. Each card is saved by itself.</p>
      <div role="status" data-testid="pulls-saved" className="mt-2 text-sm">
        {saved.length > 0 && <><p className="font-semibold">Saved:</p><ul className="list-disc pl-5">{saved.map((line, index) => <li key={index} className="wrap-anywhere">{line}</li>)}</ul></>}
      </div>
      {card ? (
        <PullFields key={card.id} card={card} opening={opening} returnTo={returnTo}
          saving={value => { busy.current = value; saving(value); }}
          back={() => { if (unsure) close(); else { setCard(null); heading.current?.focus(); } }}
          saved={line => { setSaved(lines => [...lines, line]); setCard(null); heading.current?.focus(); changed(); }}
          unconfirmed={() => { setUnsure(true); changed(); }} />
      ) : (
        <>
          <form role="search" aria-label="Pulled card" onSubmit={search} className="mt-4 flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 basis-48">
              <label htmlFor={`${prefix}q`} className="text-sm font-medium">Pulled card name</label>
              <input id={`${prefix}q`} type="search" value={draft} maxLength={100} autoComplete="off" onChange={event => setDraft(event.target.value)} className={fieldClass} />
            </div>
            <div className="min-w-0 flex-1 basis-48">
              <label htmlFor={`${prefix}set`} className="text-sm font-medium">Pulled card set</label>
              <select id={`${prefix}set`} value={set} onChange={event => choose(event.target.value)} className={fieldClass}>
                <option value="">All sets</option>
                {bySeries(sets.data?.sets ?? []).map(([series, members]) => (
                  <optgroup key={series} label={series}>{members.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>
                ))}
              </select>
            </div>
            <button type="submit" className={primaryButton}>Find card</button>
            <button type="button" onClick={close} className={secondaryButton}>Done</button>
          </form>
          {sets.error && <p role="status" className="mt-2 text-sm text-amber-900">We couldn’t load sets. You can still search by name.{" "}
            <button type="button" onClick={sets.retry} className={linkClass}>Retry sets</button></p>}
          <p ref={matches} tabIndex={-1} role="status" data-testid="pull-search-status" className="mt-2 rounded text-sm text-slate-600 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">{status}</p>
          {results.error && (
            <div role="alert" className={`mt-2 ${errorClass}`}>
              <p>{cardErrorMessage(results.error)}</p>
              <button type="button" onClick={() => { matches.current?.focus(); results.retry(); }} className={linkClass}>Try again</button>
            </div>
          )}
          {data?.more_sets && <p role="status" className="mt-2 text-sm text-slate-600">{MORE_SETS}</p>}
          {data && (data.stale || data.incomplete) && <p role="status" className={`mt-2 ${warningClass}`}>Some matches may be missing or out of date. Find card asks again.</p>}
          {cards && cards.length > 0 && (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {cards.map(item => (
                <li key={item.id} className="min-w-0">
                  <button type="button" onClick={() => setCard(item)} className="flex w-full items-center gap-3 rounded-lg border border-slate-200 bg-white p-2 text-left hover:border-emerald-700 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700">
                    <span className="block w-10 shrink-0 overflow-hidden"><CardImage url={item.image_url} alt="" /></span>
                    <span className="min-w-0 wrap-anywhere text-sm"><span className="block font-semibold">{item.name}</span><span className="text-xs text-slate-600">{item.set_name} · #{item.number}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {data && (page > 1 || data.has_more) && (
            <nav aria-label="Pulled card pages" className="mt-3 flex flex-wrap items-center justify-center gap-4">
              <button type="button" disabled={page <= 1} onClick={() => turn(page - 1)} className={secondaryButton}>Previous</button>
              <p className="text-sm text-slate-700">Page {page}{pages === null ? "" : ` of ${pages}`}</p>
              <button type="button" disabled={!data.has_more || page >= MAX_PAGE} onClick={() => turn(page + 1)} className={secondaryButton}>Next</button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Buy, Sell and Opened with their forms, and the form for pulled cards. They stay
 * in place while the page reloads, so a save in flight is never sent twice.
 */
export function SealedActions({ sealedId, name, market, returnTo, changed, holdingLink, children }: {
  sealedId: string; name: string; market: string | null; returnTo: string;
  /** Reloads the page's numbers after a save, confirmed or not. */
  changed: () => void; holdingLink?: boolean;
  /** Page content that can ask to add pulled cards to an opening. */
  children?: (addPulls: AddPulls, busy: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState<TradeType | null>(null);
  const [pulling, setPulling] = useState<OpeningRef | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  const saving = (value: boolean) => { busyNow.current = value; setBusy(value); };
  const buttons = useRef<HTMLDivElement>(null);
  const opener = useRef<TradeType>("BUY");
  /** The page's own control that opened the pull form, if it was not a button above. */
  const [from, setFrom] = useState<HTMLElement | null>(null);
  // A kept page comes back without an old form, unless that form is still saving.
  useEffect(() => () => { if (!busyNow.current) { setOpen(null); setPulling(null); setDone(false); } }, []);
  function show(type: TradeType) {
    if (busyNow.current) return;
    opener.current = type;
    setFrom(null);
    setDone(false);
    setPulling(null);
    setOpen(type);
  }
  function addPulls(opening: OpeningRef, control: HTMLElement) {
    if (busy) return;
    setFrom(control);
    setDone(false);
    setOpen(null);
    setPulling(opening);
  }
  const back = () => (from?.isConnected ? from :
    buttons.current?.querySelector<HTMLElement>(`[data-trade="${opener.current}"]`))?.focus();
  return (
    <>
      <div className="mt-6">
        <div ref={buttons} className="flex flex-wrap items-center gap-3">
          {(["BUY", "SELL", "OPEN"] as const).map(type => (
            <button key={type} type="button" data-trade={type} aria-expanded={open === type} aria-disabled={busy || undefined}
              onClick={() => show(type)} className={`${type === "BUY" ? primaryButton : secondaryButton} ${blocked}`}>{LABELS[type]}</button>
          ))}
        </div>
        <p role="status" className="mt-2 text-sm text-slate-700">{done ? "Transaction saved." : ""}</p>
        {done && holdingLink && <Link href={sealedHoldingPath(sealedId)} prefetch={false} className={linkClass}>View your holding</Link>}
        {open && <TradeForm key={open} sealedId={sealedId} name={name} type={open} market={market} returnTo={returnTo} saving={saving}
          close={() => { setOpen(null); back(); }}
          saved={opening => { setOpen(null); setDone(true); if (opening) setPulling(opening); else back(); changed(); }}
          unconfirmed={changed} />}
        {pulling && <PullForm key={pulling.id} opening={pulling} returnTo={returnTo} saving={saving} changed={changed}
          close={() => { if (!busyNow.current) { setPulling(null); back(); } }} />}
      </div>
      {children?.(addPulls, busy)}
    </>
  );
}
