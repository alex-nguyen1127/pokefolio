const DEFAULT_RETURN_PATH = "/dashboard";
/** Set by src/proxy.ts: the dashboard's address, which its layout cannot otherwise see. */
export const RETURN_PATH_HEADER = "x-pokefolio-return";

/** Return an internal dashboard path, or the fixed safe fallback. No navigation. */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") ||
      /[\\\u0000-\u0020\u007f-\u009f#]/.test(value)) return DEFAULT_RETURN_PATH;

  let decoded: string;
  try { decoded = decodeURIComponent(value); }
  catch { return DEFAULT_RETURN_PATH; }
  // Reject recursive encoding and encoded backslashes/control characters too.
  // Query values may contain URLs; only the pathname determines the destination.
  if (/[\\\u0000-\u001f\u007f-\u009f%#]/.test(decoded)) return DEFAULT_RETURN_PATH;
  const pathname = value.split("?")[0];
  const decodedPath = decoded.split("?")[0];
  // Encoded separators, dots, and '?' can change routing after normalization.
  if (/%(?:2f|2e|3f)/i.test(pathname) || decodedPath.includes("//") ||
      decodedPath.split("/").some(segment => segment === "." || segment === "..")) return DEFAULT_RETURN_PATH;
  if (decodedPath !== DEFAULT_RETURN_PATH && !decodedPath.startsWith(`${DEFAULT_RETURN_PATH}/`)) return DEFAULT_RETURN_PATH;

  const destination = new URL(value, "https://application.invalid");
  if (destination.origin !== "https://application.invalid" ||
      (destination.pathname !== DEFAULT_RETURN_PATH && !destination.pathname.startsWith(`${DEFAULT_RETURN_PATH}/`))) return DEFAULT_RETURN_PATH;
  return `${destination.pathname}${destination.search}`;
}
