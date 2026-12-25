/** Safe FastAPI UserResponse; dates remain JSON strings. */
export type User = { id: string; email: string; created_at: string };
/** Mount-time snapshot validated by the server, safe to pass to AuthProvider. */
export type InitialAuthState =
  | { status: "authenticated"; user: User; error: null }
  | { status: "unauthenticated"; user: null; error: null };

export type LoginCredentials = { email: string; password: string };
export type RegistrationCredentials = { email: string; password: string };

export function isUser(value: unknown): value is User {
  if (typeof value !== "object" || value === null) return false;
  const user = value as Record<string, unknown>;
  return Object.keys(user).length === 3 &&
    typeof user.id === "string" &&
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(user.id) &&
    typeof user.email === "string" && user.email.length > 0 &&
    user.email.length <= 255 &&
    typeof user.created_at === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(user.created_at) &&
    Number.isFinite(Date.parse(user.created_at));
}
