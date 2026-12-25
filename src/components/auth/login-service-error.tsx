"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

/** Retry the server check without treating an outage as a signed-out session. */
export function LoginServiceError() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <section aria-labelledby="login-unavailable-heading">
      <h1 id="login-unavailable-heading" className="text-2xl font-semibold tracking-tight">Sign-in is temporarily unavailable</h1>
      <p role="alert" className="mt-3 text-sm leading-6 text-slate-600">We couldn’t verify your session. Please try again. This does not mean you have been signed out.</p>
      <button type="button" disabled={pending} onClick={() => startTransition(() => router.refresh())}
        className="mt-6 w-full rounded-lg bg-emerald-900 px-4 py-3.5 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700 disabled:opacity-60">
        {pending ? "Checking session…" : "Try again"}
      </button>
      <p role="status" className="mt-2 text-sm text-slate-600">{pending ? "Checking your session. Please wait." : ""}</p>
    </section>
  );
}
