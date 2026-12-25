import "server-only";

import { randomUUID } from "node:crypto";

import { requireProtectedSession } from "../../lib/auth/protected";
import { AuthProvider } from "../auth/auth-provider";
import { DashboardShell } from "./dashboard-shell";
import { SessionError } from "./session-error";

export async function AuthenticatedDashboard() {
  // Deliberately independent of the layout: child routes can render separately.
  const session = await requireProtectedSession("/dashboard");
  if (session.status === "error") return <SessionError />;
  // A fresh server validation must replace even a same-user cached provider
  // (e.g. re-login after logout). The nonce is not a session token or stored state.
  const snapshotKey = `${session.user.id}:${session.user.email}:${randomUUID()}`;
  return (
    <AuthProvider key={snapshotKey} initialState={session}>
      <DashboardShell>
        <p className="text-xs font-semibold tracking-[0.16em] text-emerald-700">YOUR COLLECTION. A CLEARER VIEW.</p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Welcome to your dashboard</h1>
        <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">A home for your collection, with room to grow.</p>
        <section className="mt-9 rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center sm:px-10" aria-labelledby="portfolio-placeholder-heading">
          <p className="text-xs font-medium tracking-[0.14em] text-emerald-700">COMING NEXT</p>
          <h2 id="portfolio-placeholder-heading" className="mt-3 text-xl font-semibold tracking-tight">Your portfolio starts here</h2>
          <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-600">Portfolio features are not available yet. Your holdings and collection details will appear here as they become available.</p>
        </section>
      </DashboardShell>
    </AuthProvider>
  );
}
