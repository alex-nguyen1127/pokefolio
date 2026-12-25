import "server-only";

/** Trusted deployment configuration only; never use incoming request headers. */
export function backendOrigin(): URL {
  try {
    const origin = new URL(
      process.env.POKEFOLIO_BACKEND_ORIGIN ?? "http://127.0.0.1:8000",
    );
    if (
      !["http:", "https:"].includes(origin.protocol) || origin.username ||
      origin.password || origin.pathname !== "/" || origin.search || origin.hash
    ) {
      throw new Error();
    }
    return origin;
  } catch {
    // URL parsing errors can contain the configured value, including credentials.
    throw new Error("Invalid backend origin configuration");
  }
}
