// Only fixed public framework vocabulary can appear in console diagnostics.
export const diagnosticWords = new Set(`unknown error a an the this is was were has have been cannot could not be to from with in on for of and or if when during because failed failure response request server client cache entry missing invalid unexpected connection closed aborted cancelled interrupted prerender prerendering render rendering instant navigation validation page route layout boundary suspense promise dynamic data fetch fetching stream streaming chunk segment complete completed before after timeout timed out received returned found context provider value type function read reading write writing parse parsing malformed valid argument unavailable runtime component state update retry development production terminated socket`.split(" "));
export function diagnosticStencil(value: string): string {
  return value.split(/\n/)[0].toLowerCase().split(/[^a-z]+/).filter(Boolean).slice(0, 50)
    .map(word => diagnosticWords.has(word) ? word : "unknown").join(" ");
}
