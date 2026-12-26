"use client";

import Link from "next/link";
import { useState } from "react";
import { useAuth } from "../auth/auth-provider";
import type { ApiError } from "../../lib/api/errors";
import type { Transaction } from "../../lib/api/portfolio";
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
  return `${item.type === "BUY" ? "Buy" : "Sell"} ${item.quantity} × ${item.card_name} (${printingName(item.printing)}) at ${money(item.price_per_unit)} each on ${day(item.traded_on)}`;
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

export function loadMessage(error: ApiError): string {
  if (error.status === 401) return "Your session has ended. Sign in again to continue.";
  if (error.kind === "timeout") return "The request timed out. Please try again.";
  if (error.kind === "network") return "We couldn’t reach the service. Check your connection and try again.";
  return "We couldn’t load your portfolio data. Please try again.";
}

export function LoadError({ error, retry, returnTo }: { error: ApiError; retry: () => void; returnTo: string }) {
  return (
    <div role="alert" className={`mt-4 ${errorClass}`}>
      <p>{loadMessage(error)}</p>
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
