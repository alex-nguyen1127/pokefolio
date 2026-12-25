"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

export function SessionNotice() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="mx-auto w-full max-w-6xl px-6 sm:px-10">
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
        <p role="alert">We couldn’t verify your session. This does not mean you have been signed out.</p>
        <button type="button" disabled={pending} onClick={() => startTransition(() => router.refresh())}
          className="mt-2 rounded font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700 disabled:opacity-60">
          {pending ? "Checking session…" : "Try again"}
        </button>
        <span role="status" className="sr-only">{pending ? "Checking your session" : ""}</span>
      </div>
    </div>
  );
}
