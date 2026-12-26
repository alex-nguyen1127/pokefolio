"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { getSealedHolding, type Opening, type SealedHolding } from "../../lib/api/sealed";
import { day, money, printingName, profit } from "../../lib/portfolio/format";
import { DASHBOARD_PATH, HISTORY_PATH, sealedHoldingPath } from "../../lib/portfolio/view";
import { isProductId, sealedProductPath } from "../../lib/sealed/search";
import { CardImage } from "../cards/card-image";
import { useSignInRedirect } from "../cards/use-card-request";
import { eyebrowClass, linkClass, secondaryButton } from "../cards/styles";
import { Facts, LoadError, SealedBadge, describe, panelClass, useOwnerId } from "../portfolio/shared";
import { usePortfolioRequest } from "../portfolio/use-portfolio-request";
import { SealedActions, type AddPulls } from "./trade";

function OpeningCard({ opening, number, addPulls, busy }: { opening: Opening; number: number; addPulls: AddPulls; busy: boolean }) {
  const when = day(opening.traded_on);
  return (
    <li className="border-t border-slate-100 pt-4 first:border-0 first:pt-0">
      <h3 className="mb-3 font-semibold">Opening {number}: opened {opening.quantity} on {when}</h3>
      <Facts items={[
        ["Cost of what was opened", money(opening.cost)], ["Pulls worth today", money(opening.pulls_value)],
        ["Result of this opening", profit(opening.result)],
      ]} />
      {opening.unpriced_pulls > 0 && <p className="mt-2 text-sm text-slate-600">{opening.unpriced_pulls} {opening.unpriced_pulls === 1 ? "pull has" : "pulls have"} no market price and {opening.unpriced_pulls === 1 ? "is" : "are"} not counted.</p>}
      {opening.pulls.length === 0 ? <p className="mt-2 text-sm text-slate-600">No pulled cards added yet.</p> : (
        <ul aria-label={`Cards pulled on ${when}, opening ${number}`} className="mt-3 space-y-1 text-sm leading-6">
          {opening.pulls.map(pull => (
            <li key={pull.id} className="wrap-anywhere">
              {pull.card_id === null ? pull.card_name : <Link href={`/dashboard/holdings/${encodeURIComponent(pull.card_id)}`} prefetch={false} className={linkClass}>{pull.card_name}</Link>}
              {" "}({printingName(pull.printing)}) × {pull.quantity}, paid {money(pull.price_per_unit)} each, worth {money(pull.value)} today
            </li>
          ))}
        </ul>
      )}
      <button type="button" aria-disabled={busy || undefined} onClick={event => addPulls({ id: opening.transaction_id, date: opening.traded_on, number }, event.currentTarget)}
        className={`mt-3 ${secondaryButton} aria-disabled:opacity-60`}>Add pulled cards<span className="sr-only"> to opening {number}, of {when}</span></button>
    </li>
  );
}

function Details({ data, addPulls, busy }: { data: SealedHolding; addPulls: AddPulls; busy: boolean }) {
  const held = data.holding;
  return (
    <>
      <section aria-label="Numbers" className={`mt-6 ${panelClass}`}>
        <Facts items={[
          ["Quantity", String(held.quantity)], ["Average cost", money(held.average_cost)], ["Cost", money(held.cost)],
          ["Market price", money(held.market_price)], ["Value", money(held.value)],
          ["Unrealized profit", profit(held.unrealized_profit)], ["Realized profit", profit(held.realized_profit)],
          ["Price date", held.price_updated_at === null ? "Unavailable" : day(held.price_updated_at)],
        ]} />
        <p className="mt-4 text-xs text-slate-600">Sealed prices update daily and are for an unopened product.</p>
      </section>
      {data.openings.length > 0 && (
        <section aria-label="Openings" className={`mt-6 ${panelClass}`}>
          <h2 className="text-xl font-semibold tracking-tight">Openings</h2>
          <p className="mt-2 text-sm leading-6 text-slate-600">A result is what the pulls are worth today minus the cost of what was opened. It counts every pull, even if sold since. It is information only and is not added to your totals.</p>
          <ul className="mt-4 space-y-4">
            {/* Newest first, numbered from the oldest. */}
            {data.openings.map((opening, index) => <OpeningCard key={opening.transaction_id} opening={opening} number={data.openings.length - index} addPulls={addPulls} busy={busy} />)}
          </ul>
        </section>
      )}
      <section aria-label="Transactions" className={`mt-6 ${panelClass}`}>
        <h2 className="text-xl font-semibold tracking-tight">Transactions</h2>
        <ul className="mt-2 space-y-1 text-sm leading-6 text-slate-700">
          {data.transactions.map(item => <li key={item.id} className="wrap-anywhere">{describe(item)}</li>)}
        </ul>
      </section>
    </>
  );
}

export function SealedHoldingView({ sealedId }: { sealedId: string }) {
  const userId = useOwnerId();
  const known = isProductId(sealedId);
  const path = known ? sealedHoldingPath(sealedId) : DASHBOARD_PATH;
  const load = useCallback((id: string, options: { signal: AbortSignal }) =>
    isProductId(id) ? getSealedHolding(userId, id, options) : new Promise<never>(() => {}), [userId]);
  const request = usePortfolioRequest(sealedId, load);
  useSignInRedirect(request.error, path);
  const content = useRef<HTMLDivElement>(null);
  const missing = !known || request.error?.status === 404;
  const retry = () => { content.current?.focus(); request.reload(); };
  // A failed reload keeps the page, and with it an open form and its message.
  const data = request.error?.status === 401 ? undefined : request.data;
  const [kept, setKept] = useState<SealedHolding["holding"]>();
  if (data && data.holding !== kept) setKept(data.holding);
  return (
    <>
      <p className="mb-6 text-sm"><Link href={DASHBOARD_PATH} prefetch={false} className={linkClass}>Back to dashboard</Link></p>
      <div ref={content} tabIndex={-1} aria-busy={known && request.loading} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
        {missing ? (
          <>
            <h1 className="text-3xl font-semibold tracking-tight">No holding found</h1>
            <p className="mt-3 text-sm leading-6 text-slate-600">You have no transactions for a sealed product at this address.</p>
          </>
        ) : request.error && !data ? <LoadError error={request.error} returnTo={path} retry={retry} /> :
          !data ? <p role="status" className="text-sm text-slate-600">Loading holding…</p> : (
          <>
            {request.error && (
              <>
                <p className="text-sm text-slate-700">The numbers below may be out of date.</p>
                <div className="mb-6"><LoadError error={request.error} returnTo={path} retry={retry} /></div>
              </>
            )}
            <p className={eyebrowClass}><SealedBadge />YOUR HOLDING</p>
            <h1 className="mt-3 wrap-anywhere text-3xl font-semibold tracking-tight sm:text-4xl">{data.holding.card_name}</h1>
            <div className="mt-4 flex gap-4">
              <div className="w-24 shrink-0"><CardImage url={data.holding.image_url} alt="" /></div>
              <div className="min-w-0 text-sm leading-7 text-slate-600">
                <p className="wrap-anywhere">{data.holding.set_name} · {data.holding.product_type}</p>
                <p><Link href={sealedProductPath(sealedId)} prefetch={false} className={linkClass}>Product page</Link></p>
                <p><Link href={`${HISTORY_PATH}?kind=sealed`} prefetch={false} className={linkClass}>Sealed history</Link></p>
              </div>
            </div>
          </>
        )}
        {!missing && kept && request.error?.status !== 401 && (
          <SealedActions sealedId={sealedId} name={kept.card_name} market={kept.market_price} returnTo={path} changed={request.reload}>
            {(addPulls, busy) => data && <Details data={data} addPulls={addPulls} busy={busy} />}
          </SealedActions>
        )}
      </div>
    </>
  );
}
