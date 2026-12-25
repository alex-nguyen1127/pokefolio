import { defineConfig, devices } from "@playwright/test";
import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Use the managed runner: never silently test an existing development server.
const directory = process.env.POKEFOLIO_E2E_RUN_DIR;
if (!directory) throw new Error("Run npm run test:e2e to establish isolated services first");
const runDirectory = realpathSync(directory);
const temporaryRoot = realpathSync(tmpdir());
if (path.dirname(runDirectory) !== temporaryRoot || !path.basename(runDirectory).startsWith("pokefolio-proxy-e2e-")) {
  throw new Error("E2E resources must live in a runner-owned temporary directory");
}
const manifest: unknown = JSON.parse(readFileSync(path.join(runDirectory, "manifest.json"), "utf8"));
if (typeof manifest !== "object" || manifest === null || !("origin" in manifest) || typeof manifest.origin !== "string") {
  throw new Error("Invalid E2E isolation manifest");
}
const origin = new URL(manifest.origin);
if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port ||
    origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash) {
  throw new Error("E2E destination must be an explicit loopback origin");
}
if (process.env.PW_TEST_CONNECT_WS_ENDPOINT || process.env.PW_TEST_REUSE_CONTEXT) {
  throw new Error("E2E must launch a managed browser with fresh contexts");
}
// The runner and backend fixture independently reject development database use.
if (process.env.DATABASE_URL !== "" || process.env.POKEFOLIO_TEST_DATABASE_URL !== "" ||
    process.env.POKEFOLIO_PROXY_TEST_DATABASE !== path.join(runDirectory, "e2e.sqlite")) {
  throw new Error("E2E database isolation was not established");
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  globalTimeout: 840_000,
  expect: { timeout: 15_000 },
  reporter: [["./tests/e2e/safe-reporter.ts"]],
  outputDir: path.join(runDirectory, "results"),
  preserveOutput: "never",
  use: {
    baseURL: origin.origin,
    ...devices["Desktop Chrome"],
    headless: true,
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    screenshot: "off",
    trace: "off",
    video: "off",
    // Each Playwright test receives a fresh disposable browser context.
    storageState: { cookies: [], origins: [] },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
