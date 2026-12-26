"use client";

import { createContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ApiError } from "../../lib/api/errors";

/** Buy and sell controls for the card on screen, supplied by the card page's layout. */
export const CardActionsContext =
  createContext<((card: { cardId: string; cardName: string; returnTo: string }) => ReactNode) | null>(null);

type Load<T> = (key: string, options: { signal: AbortSignal }) => Promise<T>;

/**
 * Loads once per key (null means no request). A replaced request is aborted and
 * its answer ignored, so older results never overwrite newer ones.
 * ``load`` must be a stable module-level function.
 */
export function useCardRequest<T>(key: string | null, load: Load<T>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ id: string; data?: T; error?: ApiError }>();
  const id = key === null ? null : JSON.stringify([key, attempt]);
  useEffect(() => {
    if (id === null || key === null) return;
    const controller = new AbortController();
    load(key, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setResult({ id, data }); },
      cause => {
        if (controller.signal.aborted) return;
        setResult({ id, error: cause instanceof ApiError ? cause : new ApiError("network", "Unable to load cards") });
      },
    );
    return () => controller.abort();
  }, [id, key, load]);
  const current = id !== null && result?.id === id ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: id !== null && !current,
    retry: () => setAttempt(value => value + 1),
  };
}

/** A 401 means the session ended: sign in again, then return to ``returnTo``. */
export function useSignInRedirect(error: ApiError | undefined, returnTo: string) {
  const router = useRouter();
  const signedOut = error?.status === 401;
  useEffect(() => {
    if (signedOut) router.replace(`/login?${new URLSearchParams({ next: returnTo })}`);
  }, [signedOut, returnTo, router]);
}

export function cardErrorMessage(error: ApiError): string {
  if (error.status === 401) return "Your session has ended. Sign in again to continue.";
  if (error.status === 422) return "This search isn’t valid. Change it or clear it.";
  if (error.kind === "timeout") return "The request timed out. Please try again.";
  if (error.kind === "network") return "We couldn’t reach the service. Check your connection and try again.";
  if (error.status && error.status >= 500) return "Card data is temporarily unavailable. Please try again.";
  return "We couldn’t load card data. Please try again.";
}
