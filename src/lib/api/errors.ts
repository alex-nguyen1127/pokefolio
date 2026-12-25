export type ApiErrorKind = "http" | "invalid-response" | "network" | "timeout" | "cancelled" | "invalid-request";
export type FieldErrors = Partial<Record<"email" | "password", string[]>>;

/** Never retains raw bodies, submitted values, or underlying exceptions. */
export class ApiError extends Error {
  constructor(
    public readonly kind: ApiErrorKind,
    message: string,
    public readonly status?: number,
    public readonly fieldErrors: FieldErrors = {},
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function retryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
}

export function httpError(status: number, payload: unknown, retry: string | null): ApiError {
  const detail = typeof payload === "object" && payload !== null && "detail" in payload
    ? payload.detail : undefined;
  // Allowlist contract messages: never echo arbitrary server text or validation msg/input.
  const known: Record<number, readonly string[]> = {
    401: ["Invalid email or password", "Not authenticated"],
    403: ["Forbidden"], 409: ["Email already registered"],
    429: ["Too many requests"], 502: ["API unavailable"],
    503: ["Authentication unavailable"],
  };
  const defaults: Record<number, string> = {
    401: "Authentication required", 403: "Request forbidden", 409: "Request conflict",
    422: "Check the submitted fields", 429: "Too many requests",
  };
  const message = typeof detail === "string" && known[status]?.includes(detail)
    ? detail : status >= 500 ? "Service unavailable" : defaults[status] ?? "Request failed";
  const fields: FieldErrors = {};
  if (status === 422 && Array.isArray(detail)) {
    for (const item of detail) {
      if (typeof item !== "object" || item === null || !Array.isArray(item.loc)) continue;
      const field: unknown = item.loc[0] === "body" ? item.loc[1] : undefined;
      if (field === "email" || field === "password") {
        fields[field] = [field === "email" ? "Enter a valid email address (up to 255 characters)" : "Use a password between 12 and 128 characters"];
      }
    }
  }
  return new ApiError("http", message, status, fields, retryAfter(retry));
}
