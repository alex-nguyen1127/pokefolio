"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

/** Contains no private children or backend exception details. */
export function SessionError({ retry, area = "dashboard" }: { retry?: () => void; area?: "dashboard" | "cards" } = {}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <main className="mx-auto w-full max-w-xl px-6 py-20">
      <section className="rounded-2xl border border-slate-200 bg-white p-8" aria-labelledby="session-error-heading">
        <h1 id="session-error-heading" className="text-2xl font-semibold tracking-tight">{area === "cards" ? "Card pages are temporarily unavailable" : "Your dashboard is temporarily unavailable"}</h1>
        <p role="alert" className="mt-3 text-sm leading-6 text-slate-600">We couldn’t verify your session. Please try again. This does not mean you have been signed out.</p>
        <button type="button" disabled={pending} onClick={() => startTransition(() => retry ? retry() : router.refresh())}
          className="mt-6 rounded-lg bg-emerald-900 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700 disabled:opacity-60">
          {pending ? "Checking session…" : "Try again"}
        </button>
        <p role="status" className="mt-2 text-sm text-slate-600">{pending ? "Checking your session. Please wait." : ""}</p>
      </section>
    </main>
  );
}
