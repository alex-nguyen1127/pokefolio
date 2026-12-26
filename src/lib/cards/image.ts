/**
 * The one host card images may load from, set by NEXT_PUBLIC_CARD_IMAGE_HOST
 * (default in next.config.ts). Anything else shows a placeholder.
 */
export function allowedImage(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password ||
        url.host !== process.env.NEXT_PUBLIC_CARD_IMAGE_HOST) return null;
    return url.href;
  } catch {
    return null;
  }
}
