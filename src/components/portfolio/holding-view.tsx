"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { getCardHolding, type CardHolding } from "../../lib/api/portfolio";
import { day, money, printingName, profit } from "../../lib/portfolio/format";
import { DASHBOARD_PATH, HISTORY_PATH, holdingPath } from "../../lib/portfolio/view";
import { isCardId } from "../../lib/cards/search";
import { CardImage } from "../cards/card-image";
import { useSignInRedirect } from "../cards/use-card-request";
import { eyebrowClass, linkClass } from "../cards/styles";
import { Facts, LoadError, describe, panelClass, useOwnerId } from "./shared";
import { TradeControls } from "./trade-form";
import { usePortfolioRequest } from "./use-portfolio-request";

function NotFound() {
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">No holding found</h1>
      <p className="mt-3 text-sm leading-6 text-slate-600">You have no transactions for a card at this address.</p>
    </>
  );
}

function Details({ card }: { card: CardHolding }) {
  return (
    <>
      {card.holdings.map(held => (
        <section key={held.printing ?? ""} aria-label={printingName(held.printing)} className={`mt-6 ${panelClass}`}>
          <h2 className="text-xl font-semibold tracking-tight">{printingName(held.printing)}</h2>
          <div className="mt-4">
            <Facts items={[
              ["Quantity", String(held.quantity)], ["Average cost", money(held.average_cost)], ["Cost", money(held.cost)],
              ["Market price", money(held.market_price)], ["Value", money(held.value)],
              ["Unrealized profit", profit(held.unrealized_profit)], ["Realized profit", profit(held.realized_profit)],
              ["Price date", held.price_updated_at === null ? "Unavailable" : day(held.price_updated_at)],
            ]} />
          </div>
          <h3 className="mt-5 text-sm font-semibold">Transactions</h3>
          <ul className="mt-2 space-y-1 text-sm leading-6 text-slate-700">
            {held.transactions.map(item => <li key={item.id}>{describe(item)}</li>)}
          </ul>
        </section>
      ))}
    </>
  );
}

export function HoldingView({ cardId }: { cardId: string }) {
  const userId = useOwnerId();
  const known = isCardId(cardId);
  const path = known ? holdingPath(cardId) : DASHBOARD_PATH;
  const load = useCallback((id: string, options: { signal: AbortSignal }) =>
    isCardId(id) ? getCardHolding(userId, id, options) : new Promise<never>(() => {}), [userId]);
  const request = usePortfolioRequest(cardId, load);
  useSignInRedirect(request.error, path);
  const content = useRef<HTMLDivElement>(null);
  const missing = !known || request.error?.status === 404;
  const retry = () => { content.current?.focus(); request.reload(); };
  // A failed reload keeps the page, and with it an open form and its message.
  const card = request.error?.status === 401 ? undefined : request.data;
  // Outlives a reload, so that a form that is still saving stays in place when
  // this kept page is shown again.
  const [name, setName] = useState<string>();
  if (card && card.card_name !== name) setName(card.card_name);
  return (
    <>
      <p className="mb-6 text-sm"><Link href={DASHBOARD_PATH} prefetch={false} className={linkClass}>Back to dashboard</Link></p>
      <div ref={content} tabIndex={-1} aria-busy={known && request.loading} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
        {missing ? <NotFound /> :
          request.error && !card ? <LoadError error={request.error} returnTo={path} retry={retry} /> :
          !card ? <p role="status" className="text-sm text-slate-600">Loading holding…</p> : (
          <>
            {request.error && (
              <>
                <p className="text-sm text-slate-700">The numbers below may be out of date.</p>
                <div className="mb-6"><LoadError error={request.error} returnTo={path} retry={retry} /></div>
              </>
            )}
            <p className={eyebrowClass}>YOUR HOLDING</p>
            <h1 className="mt-3 break-words text-3xl font-semibold tracking-tight sm:text-4xl">{card.card_name}</h1>
            <div className="mt-4 flex gap-4">
              <div className="w-24 shrink-0"><CardImage url={card.image_url} alt="" /></div>
              <div className="min-w-0 text-sm leading-7 text-slate-600">
                <p>{card.set_name} · #{card.card_number}</p>
                <p>Last checked: {day(card.last_checked_at)}</p>
                <p><Link href={`/dashboard/cards/${encodeURIComponent(card.card_id)}`} prefetch={false} className={linkClass}>Card page</Link></p>
                <p><Link href={`${HISTORY_PATH}?${new URLSearchParams({ card: card.card_id })}`} prefetch={false} className={linkClass}>History of this card</Link></p>
              </div>
            </div>
          </>
        )}
        {!missing && name !== undefined && request.error?.status !== 401 &&
          <TradeControls cardId={cardId} cardName={name} returnTo={path} onSaved={request.reload} />}
        {!missing && card && <Details card={card} />}
      </div>
    </>
  );
}
