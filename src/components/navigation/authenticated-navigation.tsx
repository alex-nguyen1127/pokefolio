"use client";

import Link from "next/link";
import { useAuth } from "../auth/auth-provider";
import { LogoutButton } from "../auth/logout-button";
import { Brand } from "./brand";

export function AuthenticatedNavigation({ current = "dashboard" }: { current?: "dashboard" | "cards" | "history" | "analytics" }) {
  const auth = useAuth();
  return (
    <header className="flex flex-wrap items-start justify-between gap-5 border-b border-slate-200 py-7">
      <Brand />
      <nav aria-label="Account" className="flex min-w-0 flex-wrap items-start gap-5">
        {auth.status === "authenticated" && <Link href="/dashboard" prefetch={false} aria-current={current === "dashboard" ? "page" : undefined} className="rounded py-2.5 text-sm font-semibold text-emerald-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Dashboard</Link>}
        {auth.status === "authenticated" && <Link href="/dashboard/cards" prefetch={false} aria-current={current === "cards" ? "page" : undefined} className="rounded py-2.5 text-sm font-semibold text-emerald-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Browse cards</Link>}
        {auth.status === "authenticated" && <Link href="/dashboard/transactions" prefetch={false} aria-current={current === "history" ? "page" : undefined} className="rounded py-2.5 text-sm font-semibold text-emerald-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">History</Link>}
        {auth.status === "authenticated" && <Link href="/dashboard/analytics" prefetch={false} aria-current={current === "analytics" ? "page" : undefined} className="rounded py-2.5 text-sm font-semibold text-emerald-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Analytics</Link>}
        {auth.user && <p className="min-w-0 max-w-xs py-2.5 text-sm text-slate-600">
          {auth.status === "authenticated" ? "Signed in as " : "Last verified account: "}
          <span className="break-all font-medium text-slate-900">{auth.user.email}</span>
        </p>}
        {/* Keep mounted across Context errors/204 so async logout can report or navigate. */}
        <LogoutButton />
      </nav>
    </header>
  );
}
