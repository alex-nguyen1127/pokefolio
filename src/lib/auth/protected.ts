import "server-only";

import { redirect } from "next/navigation";
import { getServerSession } from "./server";
import { safeReturnPath } from "./redirect";

// Keep independent layout/page checks. The installed development renderer did
// not demonstrate one lookup per request across these boundaries, so no
// unverified memoization or persistent session cache is introduced here.

/** Reuse at each protected page/data boundary, including when a layout persists. */
export async function requireProtectedSession(returnTo: unknown = "/dashboard") {
  const session = await getServerSession();
  if (session.status === "unauthenticated") {
    const query = new URLSearchParams({ next: safeReturnPath(returnTo) });
    redirect(`/login?${query}`);
  }
  return session;
}
