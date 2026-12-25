import { ApiError, httpError } from "./errors";

export type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  signal?: AbortSignal;
  /** 1–30,000 ms; covers headers and body consumption. Default: 15,000 ms. */
  timeoutMs?: number;
};

function safePath(path: string): boolean {
  if (!path.startsWith("/api/") || /[\\\s#\u0000-\u001f\u007f]/.test(path)) return false;
  const pathname = path.split("?")[0];
  // Reject encoded path delimiters/dots (including nested encoding) rather than
  // relying on browser or upstream URL normalization to agree.
  if (/%(?:2e|2f|5c|25)/i.test(pathname)) return false;
  if (pathname.split("/").some((part) => part === "." || part === "..")) return false;
  const parsed = new URL(path, "https://application.invalid");
  return parsed.origin === "https://application.invalid" && parsed.pathname.startsWith("/api/");
}

/** Browser transport only. No redirects, retries, session state, or cookie access. */
export async function apiRequest(path: string, options: RequestOptions = {}): Promise<{ data: unknown; status: number }> {
  const { method = "GET", json, signal, timeoutMs = 15_000 } = options;
  if (!safePath(path) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 ||
      (method === "GET" && json !== undefined)) {
    throw new ApiError("invalid-request", "Invalid API request");
  }
  const controller = new AbortController();
  let stopped: "timeout" | "cancelled" | undefined;
  let responseStatus: number | undefined;
  const stop = (kind: "timeout" | "cancelled") => {
    if (!stopped) { stopped = kind; controller.abort(); }
  };
  const cancel = () => stop("cancelled");
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  // Racing also bounds body consumption when a transport fails to honor abort.
  const aborted = new Promise<never>((_, reject) => {
    const rejectAbort = () => reject(new ApiError(stopped ?? "cancelled", stopped === "timeout" ? "Request timed out" : "Request cancelled", responseStatus));
    controller.signal.addEventListener("abort", rejectAbort, { once: true });
    if (controller.signal.aborted) rejectAbort();
  });
  try {
    return await Promise.race([aborted, (async () => {
      if (controller.signal.aborted) throw new ApiError("cancelled", "Request cancelled");
      let body: string | undefined;
      try { body = json === undefined ? undefined : JSON.stringify(json); }
      catch { throw new ApiError("invalid-request", "Invalid JSON request"); }
      const response = await fetch(path, {
        method, credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
        body, signal: controller.signal,
      });
      responseStatus = response.status;
      if (response.status === 204) return { data: undefined, status: 204 };
      const text = await response.text();
      let payload: unknown;
      let validJson = false;
      if (/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
        try { payload = JSON.parse(text); validJson = true; } catch { /* Normalize below. */ }
      }
      if (!response.ok) throw httpError(response.status, payload, response.headers.get("retry-after"));
      if (!validJson) throw new ApiError("invalid-response", "Invalid API response", response.status);
      return { data: payload, status: response.status };
    })()]);
  } catch (error) {
    if (stopped) throw new ApiError(stopped, stopped === "timeout" ? "Request timed out" : "Request cancelled", responseStatus);
    if (error instanceof ApiError) throw error;
    throw new ApiError("network", "Unable to reach the service", responseStatus);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
