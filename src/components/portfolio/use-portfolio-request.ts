"use client";

import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api/errors";
import { useAuth } from "../auth/auth-provider";

type Load<T> = (key: string, options: { signal: AbortSignal }) => Promise<T>;

/**
 * Like useCardRequest, for numbers that change. A reload or a new query keeps the
 * last answer on screen until the next one; a hidden (kept) page forgets it, so
 * Back never shows old values. Nothing is asked for while the session is being
 * rechecked, and it is asked again afterwards. ``load`` must be stable.
 */
export function usePortfolioRequest<T>(key: string, load: Load<T>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ id: string; data?: T; error?: ApiError }>();
  const id = JSON.stringify([key, attempt]);
  const verified = useAuth().status === "authenticated";
  useEffect(() => {
    if (!verified) return;
    const controller = new AbortController();
    // Deferred: a page shown again suspends the session before this runs, so a
    // revoked session never sends the request.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      load(key, { signal: controller.signal }).then(
        data => { if (!controller.signal.aborted) setResult({ id, data }); },
        cause => {
          if (controller.signal.aborted) return;
          const error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to load");
        // The last answer stays available for a page that must not lose a form over it.
        setResult(previous => ({ id, error, data: previous?.data }));
        },
      );
    });
    return () => controller.abort();
  }, [id, key, load, verified]);
  useEffect(() => () => setResult(undefined), []);
  const current = result?.id === id;
  return {
    data: result?.data,
    error: current ? result.error : undefined,
    loading: !current,
    reload: () => setAttempt(value => value + 1),
  };
}
