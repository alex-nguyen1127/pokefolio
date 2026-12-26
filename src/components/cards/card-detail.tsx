"use client";

import Link from "next/link";
import { useContext, useEffect, useRef } from "react";
import { getCard, type CardDetail, type CardPrice } from "../../lib/api/cards";
import { isCardId } from "../../lib/cards/search";
import { CardImage } from "./card-image";
import { CardActionsContext, cardErrorMessage, useCardRequest, useSignInRedirect } from "./use-card-request";
import { NOT_AFFILIATED, errorClass, eyebrowClass, linkClass, warningClass } from "./styles";

const PRICE_FIELDS = [["market", "Market"], ["low", "Low"], ["mid", "Mid"], ["high", "High"]] as const;

/** A missing price is unavailable, never zero. */
function money(value: string | null, currency: string): string {
  if (value === null) return "Unavailable";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(value));
  } catch {
    return `${value} ${currency}`;
  }
}

function day(value: string | null): string {
  const time = value === null ? NaN : Date.parse(value);
  return Number.isNaN(time) ? "date unavailable" :
    new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(time);
}

function printingName(value: string): string {
  const words = value.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Price({ price, dataSource }: { price: CardPrice; dataSource: string | null }) {
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="break-words font-semibold">{printingName(price.printing)}</h3>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {PRICE_FIELDS.map(([field, label]) => (
          <div key={field} className="min-w-0">
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="break-words text-sm font-semibold">{money(price[field], price.currency)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs leading-5 text-slate-600">
        Source: {price.source} · {price.currency} · {dataSource ? `Updated by ${dataSource}` : "Updated"}: {day(price.updated_at)}
      </p>
    </li>
  );
}

function Card({ card, returnTo }: { card: CardDetail; returnTo: string }) {
  const actions = useContext(CardActionsContext);
  const facts = [
    ["Set", card.set_name], ["Number", card.number], ["Rarity", card.rarity],
    ["Card type", card.card_type], ["Pokémon types", card.types.join(", ")],
    ["HP", card.hp === null ? null : String(card.hp)], ["Artist", card.artist],
  ] as const;
  return (
    <>
      <p className={eyebrowClass}>CARD DETAILS</p>
      <h1 className="mt-3 break-words text-3xl font-semibold tracking-tight sm:text-4xl">{card.name}</h1>
      {card.stale && <p role="status" className={`mt-5 ${warningClass}`}>This card’s details and prices may be out of date.</p>}
      {actions?.({ cardId: card.id, cardName: card.name, returnTo })}
      <div className="mt-7 grid gap-8 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-xs">
          <CardImage url={card.image_large_url ?? card.image_url} alt={`Card image: ${card.name}`} eager />
        </div>
        <div className="min-w-0">
          <dl className="grid grid-cols-2 gap-4 rounded-2xl border border-slate-200 bg-white p-5">
            {facts.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="break-words text-sm font-medium">{value || "Not available"}</dd>
              </div>
            ))}
          </dl>
          <section aria-label="Prices" className="mt-8">
            <h2 className="text-xl font-semibold tracking-tight">Current market prices</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Prices may not cover 1st Edition or other special printings.</p>
            {card.prices.length === 0 ?
              <p className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">Price unavailable.</p> :
              <ul className="mt-4 space-y-3">
                {card.prices.map(price => <Price key={`${price.source} ${price.currency} ${price.printing}`} price={price} dataSource={card.data_source} />)}
              </ul>}
            <p className="mt-3 text-xs text-slate-600">Last checked: {day(card.last_checked_at)}</p>
          </section>
        </div>
      </div>
      <p className="mt-10 border-t border-slate-200 pt-5 text-xs leading-5 text-slate-600">
        {card.data_source ? `Card data from ${card.data_source}.` : "Card data source unavailable."} {NOT_AFFILIATED}
      </p>
    </>
  );
}

/** ``backPath`` and ``selfPath`` are rebuilt by the server from known search fields. */
export function CardDetailView({ id, backPath, selfPath }: { id: string; backPath: string; selfPath: string }) {
  const known = isCardId(id);
  const request = useCardRequest(known ? id : null, getCard);
  useSignInRedirect(request.error, selfPath);
  const missing = !known || request.error?.status === 404;
  const loading = !missing && request.loading;
  const announcement = missing ? "Card not found" : loading ? "Loading card…" :
    request.data ? `Card loaded: ${request.data.name}` : "";
  // The region is always present and filled afterwards, so each change is announced.
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (status.current) status.current.textContent = announcement;
  }, [announcement]);
  const content = useRef<HTMLDivElement>(null);
  /** The button disappears while loading, so focus moves to the area around it. */
  function retry() {
    content.current?.focus();
    request.retry();
  }
  return (
    <>
      <p className="mb-6 text-sm">
        <Link href={backPath} prefetch={false} className={linkClass}>
          {backPath.includes("?") ? "Back to search results" : "Back to card search"}
        </Link>
      </p>
      <div ref={content} tabIndex={-1} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
      <p ref={status} role="status" data-testid="card-status" className={loading ? "text-sm text-slate-600" : "sr-only"} />
      {missing ? (
        <>
          <h1 className="text-3xl font-semibold tracking-tight">Card not found</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">There is no card at this address.</p>
        </>
      ) : request.error ? (
        <div role="alert" className={errorClass}>
          <h1 className="text-lg font-semibold">Card unavailable</h1>
          <p>{cardErrorMessage(request.error)}</p>
          {request.error.status === 401 ?
            <Link href={`/login?${new URLSearchParams({ next: selfPath })}`} prefetch={false} className={linkClass}>Sign in</Link> :
            <button type="button" onClick={retry} className={`mt-2 ${linkClass}`}>Try again</button>}
        </div>
      ) : request.data ? <Card card={request.data} returnTo={selfPath} /> : null}
      </div>
    </>
  );
}
