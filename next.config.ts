import type { NextConfig } from "next";

/** A bare host such as "images.example.com", optionally with a port: what image URLs are compared with. */
function cardImageHost(value: string): string {
  let host = "";
  try {
    host = new URL(`https://${value}`).host;
  } catch {
    // Reported below.
  }
  if (host !== value) {
    throw new Error(
      "NEXT_PUBLIC_CARD_IMAGE_HOST must be a host name such as assets.tcgdex.net: lowercase, " +
      "optionally with a non-default port, and without https://, a path or spaces.");
  }
  return value;
}

const nextConfig: NextConfig = {
  // Allows the integration runner to use an isolated build directory.
  distDir: process.env.POKEFOLIO_NEXT_DIST_DIR ?? ".next",
  /* config options here */
  // The only host card images load from. Change it together with the card provider.
  // The value is written into the built files: rebuild after changing it.
  env: {
    NEXT_PUBLIC_CARD_IMAGE_HOST: cardImageHost(process.env.NEXT_PUBLIC_CARD_IMAGE_HOST || "assets.tcgdex.net"),
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
