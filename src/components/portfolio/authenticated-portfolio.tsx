import "server-only";

import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import { requireProtectedSession } from "../../lib/auth/protected";
import { AuthProvider } from "../auth/auth-provider";
import { DashboardShell } from "../dashboard/dashboard-shell";
import { SessionError } from "../dashboard/session-error";

/** The session gate for a portfolio page. ``returnTo`` brings the user back after sign-in. */
export async function AuthenticatedPortfolio({ returnTo, current, children }: {
  returnTo: string; current: "dashboard" | "history" | "analytics"; children: ReactNode;
}) {
  const session = await requireProtectedSession(returnTo);
  if (session.status === "error") return <SessionError />;
  // As on the dashboard, each server validation replaces any cached provider.
  const snapshotKey = `${session.user.id}:${session.user.email}:${randomUUID()}`;
  return (
    <AuthProvider key={snapshotKey} initialState={session}>
      <DashboardShell current={current}>{children}</DashboardShell>
    </AuthProvider>
  );
}
