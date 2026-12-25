import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { diagnosticStencil } from "./safe-diagnostics";

type Credentials = { email: string; password: string };
type Control = { version: string; clockOffset: number; sessionUnavailable?: boolean; loginUnavailable?: boolean; logoutUnavailable?: boolean };
type Tools = {
  seed(context?: BrowserContext): Promise<Credentials>;
  login(page: Page, credentials: Credentials, destination?: string): Promise<void>;
  dashboard(page: Page, credentials: Credentials): Promise<void>;
  allow(path: string, status: number | "network"): void;
  flags(change: Partial<Control>): Promise<void>;
  invalidate(email: string, operation: "expire" | "revoke"): void;
  newContext(): Promise<BrowserContext>;
  stage(name: string): void;
};

export const test = base.extend<{ auth: Tools }>({
  auth: [async ({ context, browser, baseURL }, provide, testInfo) => {
    if (!baseURL || !process.env.POKEFOLIO_E2E_RUN_DIR) throw new Error("Managed E2E runner required");
    const directory = process.env.POKEFOLIO_E2E_RUN_DIR;
    const file = path.join(directory, "control.json");
    const faults: string[] = [];
    const pendingDiagnostics: Promise<void>[] = [];
    const expected = new Set<string>();
    const contexts = [context];
    const attach = (owned: BrowserContext) => {
      const watch = (page: Page) => {
        page.on("pageerror", () => faults.push("uncaught browser exception"));
        page.on("console", message => {
          if (!["error", "warning"].includes(message.type())) return;
          pendingDiagnostics.push((async () => {
          if (message.type() === "error") {
            const parts = await Promise.all(message.args().map(arg => arg.evaluate((value: unknown) => {
              if (typeof value === "string") return value;
              if (value instanceof Error) {
                const messages: string[] = [];
                let current: unknown = value;
                for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
                  messages.push(current.message);
                  current = current.cause;
                }
                return messages.join("\nCAUSE: ");
              }
              if (typeof value === "object" && value !== null && "message" in value && typeof value.message === "string") return value.message;
              return "";
            }).catch(() => "")));
            const text = [message.text(), ...parts].join(" ");
            const url = message.location().url;
            const pathname = url ? new URL(url).pathname : "";
            const status = text.match(/status of (\d+)/)?.[1];
            const network = /net::ERR_FAILED/.test(text);
            if (/Failed to load resource/.test(text) &&
                ((status && expected.has(`${pathname}:${status}`)) || (network && expected.has(`${pathname}:network`)))) return;
            const patterns: [RegExp, string][] = [
              [/Connection closed/i, "connection-closed"], [/multiple renderers/i, "react-renderers"], [/order of Hooks|Rendered more|Rendered fewer/i, "react-hooks"],
              [/Cannot update.*while rendering/i, "react-render-update"], [/WebSocket/i, "websocket"],
              [/serializ|plain objects/i, "serialization"], [/hydration|hydrat|did not match|server.rendered/i, "hydration"],
              [/source map/i, "source-map"], [/unmounted/i, "unmounted"], [/CORS|cross.origin/i, "cors"],
              [/searchParams|cookies\(\)|Suspense/i, "request-boundary"], [/Cannot read properties/i, "runtime-properties"],
            ];
            const kind = /Failed to load resource/.test(text) ? `resource-${status ?? (network ? "network" : "unknown")}` : patterns.find(([pattern]) => pattern.test(text))?.[1] ?? "console";
            faults.push(kind);
            if (kind === "console") {
              const candidate = parts.find(part => /error|failed|invalid|aborted|prerender|suspend/i.test(part)) ?? text;
              for (const line of candidate.split("\nCAUSE: ")) {
                testInfo.annotations.push({ type: "console-stencil", description: diagnosticStencil(line) });
                if (line.includes("NEXT_REDIRECT")) testInfo.annotations.push({ type: "browser-signal", description: "framework-redirect" });
              }
            }
            if (kind === "console") {
              for (const keyword of ["instant", "navigation", "validation", "prefetch", "fetch", "cache", "payload", "server", "client", "router", "redirect", "promise", "unload", "permissions", "blocked", "stylesheet", "script", "nonce", "404", "401", "500", "503", "chunk", "retry", "connection", "socket", "beforeunload", "csp"]) {
                if (text.toLowerCase().includes(keyword)) faults.push(`keyword-${keyword}`);
              }
            }
          } else if (message.type() === "warning" && /hydrat|did not match|server.rendered/i.test(message.text())) faults.push("hydration warning");
          })());
        });
      };
      owned.pages().forEach(watch);
      owned.on("page", watch);
    };
    attach(context);
    const control: Control = { version: randomUUID(), clockOffset: 0 };
    const flags = async (change: Partial<Control>) => {
      Object.assign(control, change);
      await writeFile(`${file}.next`, JSON.stringify(control), { mode: 0o600 });
      await rename(`${file}.next`, file);
    };
    await flags({});
    const tools: Tools = {
      flags,
      allow: (pathname, status) => { expected.add(`${pathname}:${status}`); },
      stage: name => { testInfo.annotations.push({ type: "auth-stage", description: name }); },
      async seed(owned = context) {
        const credentials = { email: `e2e-${randomUUID()}@example.com`, password: `Synthetic passphrase ${randomUUID()}` };
        const response = await owned.request.post("/api/auth/register", { data: credentials, headers: { Origin: baseURL } });
        expect(response.status(), "Synthetic registration succeeds through real FastAPI").toBe(201);
        return credentials;
      },
      async login(page, credentials, destination = "/login") {
        tools.stage("login");
        await page.goto(destination);
        const form = page.locator("form:visible");
        await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
        await form.getByLabel("Password", { exact: true }).fill(credentials.password);
        await form.getByRole("button", { name: "Sign in", exact: true }).click();
        await tools.dashboard(page, credentials);
      },
      async dashboard(page, credentials) {
        tools.stage("dashboard");
        await expect(page).toHaveURL(/\/dashboard(?:\?.*)?$/);
        await expect(page.locator('[data-session-ready="true"]:visible')).toHaveCount(1);
        await expect(page.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toBeVisible();
        // Assertions use booleans to keep account data out of failure values.
        await expect.poll(async () => page.getByRole("navigation", { name: "Account" }).evaluate((node, email) => node.textContent?.includes(email) ?? false, credentials.email)).toBe(true);
      },
      invalidate(email, operation) {
        execFileSync(path.resolve("backend/.venv/bin/python"), ["scripts/e2e_session.py"], {
          input: JSON.stringify({ email, operation }), stdio: ["pipe", "pipe", "pipe"], timeout: 10_000,
        });
      },
      async newContext() {
        const owned = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        contexts.push(owned); attach(owned); return owned;
      },
    };
    try {
      await provide(tools);
      await Promise.all(pendingDiagnostics);
      if (faults.length) {
        for (const value of new Set(faults)) testInfo.annotations.push({ type: "browser-signal", description: value });
        throw new Error("Unexpected browser faults (details redacted)");
      }
    } finally {
      // Do not remove errors or change status. Sanitize before Playwright can
      // write its automatic error-context file or send errors to the reporter.
      for (const error of testInfo.errors) {
        const detail = error.message ?? "";
        const check = ["toHaveCount", "toHaveURL", "toBeVisible", "toBeHidden", "toHaveText", "toEqual", "toBe", "toBeDisabled", "toContainText", "strict mode violation", "Timeout"].find(value => detail.includes(value)) ?? "assertion";
        testInfo.annotations.push({ type: "auth-check", description: check });
        error.message = "Authentication browser check failed (details redacted)";
        error.stack = undefined;
        error.errorContext = undefined;
        error.value = undefined;
        error.cause = undefined;
      }
      for (const owned of contexts.slice(1)) await owned.close();
      await flags({ sessionUnavailable: false, loginUnavailable: false, logoutUnavailable: false });
      // Verify the control remains in the owned fixture, never a production path.
      JSON.parse(await readFile(file, "utf8"));
    }
  }, { auto: true }],
});
export { expect };
export function latch() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
