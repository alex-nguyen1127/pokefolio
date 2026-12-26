"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { getCard } from "../../lib/api/cards";
import { createTransaction, getCardHolding, outcomeUnknown } from "../../lib/api/portfolio";
import { ApiError, type FieldErrors } from "../../lib/api/errors";
import { localToday, money, printingName } from "../../lib/portfolio/format";
import { HISTORY_PATH, holdingPath } from "../../lib/portfolio/view";
import { useCardRequest, useSignInRedirect } from "../cards/use-card-request";
import { errorClass, fieldClass, linkClass, primaryButton, secondaryButton, warningClass } from "../cards/styles";
import { LoadError, panelClass, useOwnerId } from "./shared";
import { usePortfolioRequest } from "./use-portfolio-request";

export type TradeType = "BUY" | "SELL";
type Field = "quantity" | "price_per_unit" | "printing" | "traded_on";
const FIELDS: Field[] = ["printing", "quantity", "price_per_unit", "traded_on"];
const blocked = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

function TradeForm({ cardId, cardName, type: initialType, returnTo, close, saved, unconfirmed, saving }: {
  cardId: string; cardName: string; type: TradeType; returnTo: string; close: () => void; saved: () => void;
  unconfirmed: () => void; saving: (busy: boolean) => void;
}) {
  const userId = useOwnerId();
  const load = useCallback(async (id: string, options: { signal: AbortSignal }) => {
    try {
      return await getCardHolding(userId, id, options);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null; // Never traded.
      throw error;
    }
  }, [userId]);
  const holding = usePortfolioRequest(cardId, load);
  // Printings and price hints; the form still works without them.
  const card = useCardRequest(cardId, getCard);
  const [type, setType] = useState<TradeType>(initialType);
  const [printing, setPrinting] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState("");
  const [date, setDate] = useState(() => localToday());
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ApiError>();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const prefix = useId();
  useSignInRedirect([holding.error, problem].find(error => error?.status === 401), returnTo);
  useEffect(() => { heading.current?.focus(); }, []);

  const rows = holding.data?.holdings ?? [];
  const prices = (card.data?.prices ?? []).filter(item => item.currency === "USD");
  const owned = rows.filter(row => row.quantity > 0).map(row => ({ value: row.printing ?? "", quantity: row.quantity }));
  const known = [...new Set([...(holding.data?.known_printings ?? []), ...prices.map(item => item.printing)])].sort();
  const values = type === "SELL" ? owned.map(item => item.value) : [...known, ""];
  const chosen = printing !== null && values.includes(printing) ? printing : values[0] ?? "";
  const market = prices.find(item => item.printing === chosen && item.market !== null)?.market ??
    rows.find(row => row.printing === chosen)?.market_price ?? null;
  const unsure = problem !== undefined && outcomeUnknown(problem);
  const nothingToSell = type === "SELL" && holding.data !== undefined && owned.length === 0;

  function focusField(found: FieldErrors) {
    const first = FIELDS.find(field => found[field]);
    if (first) form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || unsure || nothingToSell || holding.data === undefined) return;
    const found: FieldErrors = {};
    if (!/^\d+$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > 2_147_483_647) found.quantity = ["Enter a whole number of copies, 1 or more"];
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(price)) found.price_per_unit = ["Enter a price of 0 or more with at most 2 decimal places"];
    if (!date) found.traded_on = ["Enter a date"];
    else if (date > localToday()) found.traded_on = ["The date can’t be in the future"];
    setErrors(found);
    setProblem(undefined);
    if (Object.keys(found).length) return focusField(found);
    lock.current = true;
    setPending(true);
    saving(true);
    try {
      await createTransaction(userId, {
        card_id: cardId, type, quantity: Number(quantity), price_per_unit: price, traded_on: date,
        ...(chosen ? { printing: chosen } : {}),
      });
      saving(false);
      saved();
    } catch (cause) {
      const error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to save");
      setProblem(error);
      setErrors(error.fieldErrors);
      focusField(error.fieldErrors);
      lock.current = false;
      setPending(false);
      saving(false);
      // Show what is really saved now; nothing is sent again.
      if (outcomeUnknown(error)) unconfirmed();
    }
  }

  const message = !problem ? null :
    unsure ? "We couldn’t confirm the save. It may have been saved. Check your history before entering it again." :
    problem.status === 409 ? "Not saved: you don’t own enough copies of this printing on that date." :
    problem.status === 422 ? "Not saved: check the highlighted fields." :
    problem.status === 401 ? "Not saved: your session has ended. Sign in again." :
    problem.status === 404 ? "Not saved: this card no longer exists." :
    "Not saved: the request was refused. Reload the page and try again.";
  const invalid = (field: Field, hint?: string) => ({
    name: field, id: `${prefix}${field}`, "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": [errors[field] && `${prefix}${field}-error`, hint].filter(Boolean).join(" ") || undefined,
  });
  const note = (field: Field) => errors[field] &&
    <p id={`${prefix}${field}-error`} className="mt-1 text-sm text-red-800">{errors[field]![0]}</p>;
  const label = (field: string, value: string) => <label htmlFor={`${prefix}${field}`} className="text-sm font-medium">{value}</label>;

  return (
    <section aria-labelledby={`${prefix}heading`} className={`mt-4 ${panelClass}`}>
      <h2 ref={heading} tabIndex={-1} id={`${prefix}heading`} className="rounded text-lg font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
        {type === "BUY" ? "Record a purchase" : "Record a sale"}: {cardName}
      </h2>
      {holding.error && holding.data === undefined ? <LoadError error={holding.error} retry={holding.reload} returnTo={returnTo} /> :
        holding.data === undefined ? <p role="status" className="mt-3 text-sm text-slate-600">Loading form…</p> : (
        <form ref={form} noValidate onSubmit={submit} className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            {label("type", "Type")}
            <select id={`${prefix}type`} value={type} onChange={event => { setType(event.target.value === "SELL" ? "SELL" : "BUY"); setErrors({}); }} className={fieldClass}>
              <option value="BUY">Buy</option>
              <option value="SELL">Sell</option>
            </select>
          </div>
          <div>
            {label("printing", "Printing")}
            <select {...invalid("printing")} value={chosen} onChange={event => setPrinting(event.target.value)} disabled={nothingToSell} className={fieldClass}>
              {type === "SELL" ?
                owned.map(item => <option key={item.value} value={item.value}>{printingName(item.value || null)} ({item.quantity} owned)</option>) :
                values.map(value => <option key={value} value={value}>{printingName(value || null)}</option>)}
            </select>
            {note("printing")}
          </div>
          <div>
            {label("quantity", "Quantity")}
            <input {...invalid("quantity")} type="number" min={1} step={1} inputMode="numeric" required value={quantity} onChange={event => setQuantity(event.target.value)} className={fieldClass} />
            {note("quantity")}
          </div>
          <div>
            {label("price_per_unit", "Price per card (USD)")}
            <input {...invalid("price_per_unit", `${prefix}hint`)} type="text" inputMode="decimal" autoComplete="off" required value={price} onChange={event => setPrice(event.target.value)} className={fieldClass} />
            <p id={`${prefix}hint`} className="mt-1 text-xs text-slate-600">{market === null ? "No saved market price for this printing." : `Market price: ${money(market)}`}</p>
            {note("price_per_unit")}
          </div>
          <div>
            {label("traded_on", "Date")}
            <input {...invalid("traded_on")} type="date" max={localToday()} required value={date} onChange={event => setDate(event.target.value)} className={fieldClass} />
            {note("traded_on")}
          </div>
          <div className="sm:col-span-2">
            {nothingToSell && <p role="status" className={`mb-3 ${warningClass}`}>You don’t own any copies of this card to sell.</p>}
            {message && (
              <div role="alert" className={`mb-3 ${errorClass}`}>
                <p>{message}</p>
                {unsure && <Link href={`${HISTORY_PATH}?${new URLSearchParams({ card: cardId })}`} prefetch={false} className={linkClass}>Check your history</Link>}
              </div>
            )}
            {/* aria-disabled, not disabled, so that the focused button keeps the focus. */}
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={nothingToSell} aria-disabled={pending || unsure || undefined} className={`${primaryButton} ${blocked}`}>{pending ? "Saving…" : "Save"}</button>
              <button type="button" onClick={() => { if (!lock.current) close(); }} aria-disabled={pending || undefined} className={`${secondaryButton} ${blocked}`}>Cancel</button>
            </div>
            <p role="status" className="mt-2 text-sm text-slate-600">{pending ? "Saving. The form stays open until there is an answer." : ""}</p>
          </div>
        </form>
      )}
    </section>
  );
}

/** Buy and Sell buttons with their form, for the card page and the holding page. */
export function TradeControls({ cardId, cardName, returnTo, onSaved }: {
  cardId: string; cardName: string; returnTo: string;
  /** Reloads the page's numbers after a save, confirmed or not. */
  onSaved?: () => void;
}) {
  const [open, setOpen] = useState<TradeType | null>(null);
  const [done, setDone] = useState(false);
  const buttons = useRef<HTMLDivElement>(null);
  const opener = useRef<TradeType>("BUY");
  // While a save is unanswered the form stays, so that it cannot be sent twice.
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  const saving = (value: boolean) => { busyNow.current = value; setBusy(value); };
  // A kept page comes back without an old form, unless that form is still saving.
  useEffect(() => () => { if (!busyNow.current) { setOpen(null); setDone(false); } }, []);
  const show = (type: TradeType) => {
    if (busyNow.current) return;
    opener.current = type;
    setDone(false);
    setOpen(type);
  };
  function close(saved: boolean) {
    setOpen(null);
    setDone(saved);
    buttons.current?.querySelector<HTMLElement>(`[data-trade="${opener.current}"]`)?.focus();
  }
  return (
    <div className="mt-6">
      <div ref={buttons} className="flex flex-wrap items-center gap-3">
        <button type="button" data-trade="BUY" aria-expanded={open === "BUY"} aria-disabled={busy || undefined} onClick={() => show("BUY")} className={`${primaryButton} ${blocked}`}>Buy</button>
        <button type="button" data-trade="SELL" aria-expanded={open === "SELL"} aria-disabled={busy || undefined} onClick={() => show("SELL")} className={`${secondaryButton} ${blocked}`}>Sell</button>
      </div>
      <p role="status" className="mt-2 text-sm text-slate-700">{done ? "Transaction saved." : ""}</p>
      {done && !onSaved && <Link href={holdingPath(cardId)} prefetch={false} className={linkClass}>View your holding</Link>}
      {open && <TradeForm key={open} cardId={cardId} cardName={cardName} type={open} returnTo={returnTo}
        close={() => close(false)} saved={() => { close(true); onSaved?.(); }}
        unconfirmed={() => onSaved?.()} saving={saving} />}
    </div>
  );
}
