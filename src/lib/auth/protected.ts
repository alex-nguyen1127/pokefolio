import "server-only";

import * as nextHeaders from "next/headers";
import { redirect } from "next/navigation";
import { getServerSession } from "./server";
import { RETURN_PATH_HEADER, safeReturnPath } from "./redirect";

// Keep independent layout/page checks. The installed development renderer did
// not demonstrate one lookup per request across these boundaries, so no
// unverified memoization or persistent session cache is introduced here.

/** Reuse at each protected page/data boundary, including when a layout persists. */
export async function requireProtectedSession(returnTo: unknown = "/dashboard") {
  const session = await getServerSession();
  if (session.status === "unauthenticated") {
    let next = safeReturnPath(returnTo);
    if (next === "/dashboard") {
      // Keeps the dashboard's search, sort and page through sign-in.
      const requested = (await nextHeaders.headers?.())?.get(RETURN_PATH_HEADER);
      if (requested) next = safeReturnPath(requested);
    }
    const query = new URLSearchParams({ next });
    redirect(`/login?${query}`);
  }
  return session;
}
