"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { getSealed, type SealedDetail } from "../../lib/api/sealed";
import { day, money } from "../../lib/portfolio/format";
import { isProductId } from "../../lib/sealed/search";
import { CardImage } from "../cards/card-image";
import { useSignInRedirect } from "../cards/use-card-request";
import { NOT_AFFILIATED, eyebrowClass, linkClass } from "../cards/styles";
import { Facts, LoadError, SealedBadge, panelClass } from "../portfolio/shared";
import { usePortfolioRequest } from "../portfolio/use-portfolio-request";
import { SealedActions } from "./trade";

function Details({ product }: { product: SealedDetail }) {
  return (
    <>
      <div className="mt-7 grid gap-8 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-56">
          <CardImage url={product.image_url} alt={`Product image: ${product.name}`} eager />
        </div>
        <div className="min-w-0 space-y-6">
          <dl className={`grid grid-cols-2 gap-4 ${panelClass}`}>
            {[["Type", product.type], ["Set", product.set_name]].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="break-words text-sm font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <section aria-label="Prices" className={panelClass}>
            <h2 className="mb-4 text-xl font-semibold tracking-tight">Current prices</h2>
            <Facts items={[
              ["Market", money(product.market_price)], ["Low", money(product.low_price)],
              ["Mid", money(product.mid_price)], ["High", money(product.high_price)],
            ]} />
            <p className="mt-4 text-xs leading-5 text-slate-600">
              {product.price_updated_at === null ? "No price has been published for this product." :
                `Price date: ${day(product.price_updated_at)} · ${product.currency}${product.source ? ` · Source: ${product.source}` : ""}.`}
              {" "}Sealed prices update daily. They are for an unopened product.
            </p>
          </section>
        </div>
      </div>
      <p className="mt-10 border-t border-slate-200 pt-5 text-xs leading-5 text-slate-600">{NOT_AFFILIATED}</p>
    </>
  );
}

/** ``backPath`` and ``selfPath`` are rebuilt by the server from known search fields. */
export function SealedProductView({ id, backPath, selfPath }: { id: string; backPath: string; selfPath: string }) {
  const known = isProductId(id);
  const load = useCallback((key: string, options: { signal: AbortSignal }) =>
    isProductId(key) ? getSealed(key, options) : new Promise<never>(() => {}), []);
  const request = usePortfolioRequest(id, load);
  useSignInRedirect(request.error, selfPath);
  const missing = !known || request.error?.status === 404;
  const product = request.error ? undefined : request.data;
  const content = useRef<HTMLDivElement>(null);
  // Outlives a hidden page, so that a form that is still saving stays in place.
  const [kept, setKept] = useState<SealedDetail>();
  if (product && product !== kept) setKept(product);
  return (
    <>
      <p className="mb-6 text-sm"><Link href={backPath} prefetch={false} className={linkClass}>
        {backPath.includes("kind=sealed") ? "Back to sealed products" : "Back to search results"}
      </Link></p>
      <div ref={content} tabIndex={-1} aria-busy={known && request.loading} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
        {missing ? (
          <>
            <h1 className="text-3xl font-semibold tracking-tight">Product not found</h1>
            <p className="mt-3 text-sm leading-6 text-slate-600">There is no sealed product at this address.</p>
          </>
        ) : request.error ? <LoadError what="sealed products" error={request.error} returnTo={selfPath} retry={() => { content.current?.focus(); request.reload(); }} /> :
          !product ? <p role="status" className="text-sm text-slate-600">Loading product…</p> : (
          <>
            <p className={eyebrowClass}><SealedBadge />PRODUCT DETAILS</p>
            <h1 className="mt-3 wrap-anywhere text-3xl font-semibold tracking-tight sm:text-4xl">{product.name}</h1>
          </>
        )}
        {!missing && kept && request.error?.status !== 401 &&
          <SealedActions sealedId={id} name={kept.name} market={kept.market_price} returnTo={selfPath} changed={request.reload} holdingLink />}
        {!missing && product && <Details product={product} />}
      </div>
    </>
  );
}
