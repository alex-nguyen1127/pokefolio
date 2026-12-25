"use client";

import { useState } from "react";
import { allowedImage } from "../../lib/cards/image";

const frame = "aspect-[5/7] w-full rounded-lg";

/** Loads straight from the image host, without Next.js image optimization. */
export function CardImage({ url, alt, eager = false }: { url: string | null; alt: string; eager?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const source = allowedImage(url);
  if (!source || failed === source) {
    return (
      <div role={alt ? "img" : undefined} aria-label={alt ? `${alt} unavailable` : undefined} aria-hidden={alt ? undefined : true}
        className={`${frame} flex items-center justify-center border border-dashed border-slate-300 bg-slate-100 p-3 text-center text-xs text-slate-600`}>
        Image unavailable
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the spec forbids copying images through next/image
    <img src={source} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer"
      onError={() => setFailed(source)} className={`${frame} object-contain`} />
  );
}
