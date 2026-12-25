import "server-only";

import { cookies } from "next/headers";
import { connection } from "next/server";
import { backendOrigin } from "../api/backend-origin";
import { ApiError, httpError } from "../api/errors";
import { isUser, type InitialAuthState } from "./types";

export type ServerSessionResult = InitialAuthState | {
  status: "error";
  user: null;
  error: ApiError;
};

// Matches backend/app/core/config.py; FastAPI has no cookie-name env override.
const SESSION_COOKIE_NAME = "pokefolio_session";

/** Request-time validation only. Call inside a Server Component under Suspense.
 * Never wrap in a persistent cache or infer authorization from a layout alone.
 * The error result must be handled on the server, not passed as initialState.
 */
export async function getServerSession(
  { timeoutMs = 15_000 }: { timeoutMs?: number } = {},
): Promise<ServerSessionResult> {
  // Explicitly exclude all session transport work from Cache Components prerender.
  await connection();
  // Keep outside try/catch: Next.js uses request-time signals during prerendering.
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return { status: "unauthenticated", user: null, error: null };

  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 ||
      // RFC 6265 cookie-octet: disallow cookie/header injection without rewriting
      // the opaque value or forwarding any other incoming cookie.
      !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(token)) {
    return { status: "error", user: null, error: new ApiError("invalid-request", "Invalid session verification request") };
  }

  let target: URL;
  try {
    target = new URL("/auth/me", backendOrigin());
  } catch {
    return { status: "error", user: null, error: new ApiError("invalid-request", "Invalid backend origin configuration") };
  }

  const controller = new AbortController();
  let status: number | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new ApiError("timeout", "Session verification timed out", status));
    }, timeoutMs);
  });

  try {
    return await Promise.race([deadline, (async (): Promise<ServerSessionResult> => {
      const response = await fetch(target, {
        method: "GET",
        headers: { Accept: "application/json", Cookie: `${SESSION_COOKIE_NAME}=${token}` },
        cache: "no-store",
        // Expose the status, but never send the cookie to a redirect destination.
        redirect: "manual",
        signal: controller.signal,
      });
      status = response.status;
      if (status === 401) return { status: "unauthenticated", user: null, error: null };
      if (status !== 200) throw httpError(status, undefined, response.headers.get("retry-after"));

      if (!/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
        throw new ApiError("invalid-response", "Invalid session response", status);
      }
      const text = await response.text();
      let value: unknown;
      try { value = JSON.parse(text); }
      catch { throw new ApiError("invalid-response", "Invalid session response", status); }
      if (!isUser(value)) throw new ApiError("invalid-response", "Invalid user response", status);
      return { status: "authenticated", user: value, error: null };
    })()]);
  } catch (cause) {
    const error = timedOut
      ? new ApiError("timeout", "Session verification timed out", status)
      : cause instanceof ApiError ? cause : new ApiError("network", "Unable to verify the session", status);
    return { status: "error", user: null, error };
  } finally {
    clearTimeout(timer);
    // Also release unused bodies on 401, redirects, and other unexpected statuses.
    controller.abort();
  }
}
