"use client";

import Link from "next/link";
import { useState } from "react";
import { useAuth } from "../auth/auth-provider";
import type { ApiError } from "../../lib/api/errors";
import type { Transaction } from "../../lib/api/portfolio";
import type { Kind } from "../../lib/portfolio/view";
import { day, money, printingName } from "../../lib/portfolio/format";
import { errorClass, linkClass, secondaryButton } from "../cards/styles";

/**
 * The signed-in user's ID, kept while the shell rechecks the session with the
 * page hidden. The shell shows the page again only for this same user.
 */
export function useOwnerId(): string {
  const { user } = useAuth();
  const [id] = useState(() => user!.id);
  return id;
}

export const panelClass = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-6";

export function describe(item: Transaction): string {
  // An opening is not a sale and has no price.
  if (item.type === "OPEN") return `Opened ${item.quantity} × ${item.card_name} on ${day(item.traded_on)}`;
  const what = item.kind === "sealed" ? "sealed" : printingName(item.printing);
  return `${item.type === "BUY" ? "Buy" : "Sell"} ${item.quantity} × ${item.card_name} (${what}) at ${money(item.price_per_unit)} each on ${day(item.traded_on)}`;
}

export function SealedBadge() {
  return <span className="mr-1.5 inline-block rounded border border-slate-400 px-1.5 text-xs font-semibold tracking-normal text-slate-700">Sealed</span>;
}

const KINDS = [[undefined, "All", "cards and sealed products"], ["card", "Cards", "cards only"], ["sealed", "Sealed", "sealed products only"]] as const;

/**
 * All, Cards or Sealed. Radio buttons: one of three is always chosen, and their
 * names stay apart from the buttons of the pages that use this.
 */
export function KindSwitch({ value, choose }: { value: Kind | undefined; choose: (kind: Kind | undefined) => void }) {
  return (
    <fieldset className="mt-6 min-w-0">
      <legend className="sr-only">Show</legend>
      <div className="flex flex-wrap gap-2">
        {KINDS.map(([kind, name]) => (
          <label key={name} className="flex min-h-11 cursor-pointer items-center rounded-full border border-slate-500 bg-white px-4 text-sm font-medium text-slate-800 has-[:checked]:border-emerald-800 has-[:checked]:bg-emerald-800 has-[:checked]:text-white has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald-700">
            <input type="radio" name="kind" checked={value === kind} onChange={() => choose(kind)} className="sr-only" />
            {name}
          </label>
        ))}
      </div>
      <p className="mt-2 text-sm text-slate-600">Showing {KINDS.find(([kind]) => kind === value)![2]}.</p>
    </fieldset>
  );
}

export function Facts({ items }: { items: (readonly [string, string])[] }) {
  return (
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-slate-500">{label}</dt>
          <dd className="break-words text-sm font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function loadMessage(error: ApiError, what = "your portfolio data"): string {
  if (error.status === 401) return "Your session has ended. Sign in again to continue.";
  if (error.kind === "timeout") return "The request timed out. Please try again.";
  if (error.kind === "network") return "We couldn’t reach the service. Check your connection and try again.";
  return `We couldn’t load ${what}. Please try again.`;
}

export function LoadError({ error, retry, returnTo, what }: { error: ApiError; retry: () => void; returnTo: string; what?: string }) {
  return (
    <div role="alert" className={`mt-4 ${errorClass}`}>
      <p>{loadMessage(error, what)}</p>
      {error.status === 401 ?
        <Link href={`/login?${new URLSearchParams({ next: returnTo })}`} prefetch={false} className={linkClass}>Sign in</Link> :
        <button type="button" onClick={retry} className={`mt-2 ${linkClass}`}>Try again</button>}
    </div>
  );
}

export function Pager({ page, pages, turn }: { page: number; pages: number; turn: (page: number) => void }) {
  if (page > pages) {
    return <button type="button" onClick={() => turn(1)} className={`mt-4 ${secondaryButton}`}>Go to page 1</button>;
  }
  if (pages < 2) return null;
  return (
    <nav aria-label="Pagination" className="mt-6 flex flex-wrap items-center justify-center gap-4">
      <button type="button" disabled={page <= 1} onClick={() => turn(page - 1)} className={secondaryButton}>Previous</button>
      <p className="text-sm text-slate-700">Page {page} of {pages}</p>
      <button type="button" disabled={page >= pages} onClick={() => turn(page + 1)} className={secondaryButton}>Next</button>
    </nav>
  );
}
