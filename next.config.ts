import type { NextConfig } from "next";

/** A bare host such as "images.example.com", optionally with a port: what image URLs are compared with. */
function imageHost(name: string, value: string): string {
  let host = "";
  try {
    host = new URL(`https://${value}`).host;
  } catch {
    // Reported below.
  }
  if (host !== value) {
    throw new Error(
      `${name} must be a host name such as assets.tcgdex.net: lowercase, ` +
      "optionally with a non-default port, and without https://, a path or spaces.");
  }
  return value;
}

const nextConfig: NextConfig = {
  // Allows the integration runner to use an isolated build directory.
  distDir: process.env.POKEFOLIO_NEXT_DIST_DIR ?? ".next",
  /* config options here */
  // The only hosts card and sealed product images load from. Change each together with
  // its provider. The values are written into the built files: rebuild after changing them.
  env: {
    NEXT_PUBLIC_CARD_IMAGE_HOST: imageHost("NEXT_PUBLIC_CARD_IMAGE_HOST", process.env.NEXT_PUBLIC_CARD_IMAGE_HOST || "assets.tcgdex.net"),
    NEXT_PUBLIC_SEALED_IMAGE_HOST: imageHost("NEXT_PUBLIC_SEALED_IMAGE_HOST", process.env.NEXT_PUBLIC_SEALED_IMAGE_HOST || "tcgplayer-cdn.tcgplayer.com"),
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
