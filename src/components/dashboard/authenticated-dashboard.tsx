import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

import { backendOrigin } from "../../lib/api/backend-origin";
import { requireProtectedSession } from "../../lib/auth/protected";
import { DashboardPortfolio } from "../portfolio/dashboard-portfolio";
import { AuthProvider } from "../auth/auth-provider";
import { DashboardShell } from "./dashboard-shell";
import { SessionError } from "./session-error";

/**
 * Lets the server's HTML show the empty state at once. Any doubt means false;
 * the browser then asks for the portfolio itself. The session is already checked.
 */
async function hasNoTransactions(userId: string): Promise<boolean> {
  try {
    const token = (await cookies()).get("pokefolio_session")?.value;
    // As in lib/auth/server.ts: only cookie characters are forwarded.
    if (!token || !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(token)) return false;
    const response = await fetch(new URL(`/users/${encodeURIComponent(userId)}/portfolio/history?limit=1`, backendOrigin()), {
      headers: { Accept: "application/json", Cookie: `pokefolio_session=${token}` },
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(5_000),
    });
    return response.status === 200 && (await response.json())?.total === 0;
  } catch {
    return false;
  }
}

export async function AuthenticatedDashboard() {
  // Deliberately independent of the layout: child routes can render separately.
  const session = await requireProtectedSession("/dashboard");
  if (session.status === "error") return <SessionError />;
  const empty = await hasNoTransactions(session.user.id);
  // A fresh server validation must replace even a same-user cached provider
  // (e.g. re-login after logout). The nonce is not a session token or stored state.
  const snapshotKey = `${session.user.id}:${session.user.email}:${randomUUID()}`;
  return (
    <AuthProvider key={snapshotKey} initialState={session}>
      <DashboardShell>
        <p className="text-xs font-semibold tracking-[0.16em] text-emerald-700">YOUR COLLECTION. A CLEARER VIEW.</p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Welcome to your dashboard</h1>
        <p className="mt-3 max-w-xl text-sm leading-6 text-slate-600">What you own, what it is worth and how it has done. All amounts are USD.</p>
        <DashboardPortfolio initiallyEmpty={empty} />
      </DashboardShell>
    </AuthProvider>
  );
}
