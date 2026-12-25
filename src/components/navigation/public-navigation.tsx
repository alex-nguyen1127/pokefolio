import Link from "next/link";
import { Brand } from "./brand";

export function PublicNavigation({ status = "unauthenticated" }: {
  status?: "authenticated" | "unauthenticated" | "error" | "loading";
}) {
  return (
    <header className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-7 sm:px-10">
      <Brand />
      <nav aria-label="Main" className="flex flex-wrap items-center gap-4 text-sm font-medium">
        {status === "unauthenticated" && <>
          <Link href="/login" prefetch={false} className="rounded text-emerald-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Sign in</Link>
          <Link href="/register" prefetch={false} className="rounded-lg bg-emerald-900 px-4 py-2.5 text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Create account</Link>
        </>}
        {status === "authenticated" && <Link href="/dashboard" prefetch={false} className="rounded-lg bg-emerald-900 px-4 py-2.5 text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Dashboard</Link>}
        {status === "loading" && <span role="status" className="text-slate-600">Checking session…</span>}
        {status === "error" && <span className="text-slate-600">Session status unavailable</span>}
      </nav>
    </header>
  );
}
