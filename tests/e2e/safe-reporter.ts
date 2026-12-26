import { diagnosticWords } from "./safe-diagnostics";
import type { Reporter, TestCase, TestResult, FullResult } from "@playwright/test/reporter";

const safeStages = new Set([
  "homepage", "registration navigation and hydration", "login navigation and hydration",
  "login URL", "login heading", "login fields", "login password contract",
  "login visibility hydration", "direct anonymous dashboard request",
]);

/** Never print locator snapshots, console text, HTTP data or raw exceptions. */
export default class SafeReporter implements Reporter {
  private counts = { passed: 0, failed: 0, skipped: 0 };
  onTestEnd(test: TestCase, result: TestResult) {
    const id = test.title.match(/^(?:auth|cards|portfolio)-\d{2}/)?.[0] ?? "public browser smoke";
    console.log(`E2E ${result.status}: ${id}`);
    if (result.status === "passed") this.counts.passed++;
    else if (result.status === "skipped") this.counts.skipped++;
    else this.counts.failed++;
    for (const annotation of result.annotations) {
      if (annotation.type === "history-result" && ["bfcache observed", "bfcache not observed"].includes(annotation.description ?? "")) console.log(`E2E observation: ${annotation.description}`);
      if (annotation.type === "cross-tab-result" && annotation.description === "cleared before activation") console.log("E2E observation: background private content cleared before activation");
    }
    if (result.status !== "passed") {
      const message = result.errors.map(error => error.message ?? "").join(" ");
      const category = /Executable doesn't exist/.test(message) ? "Chromium executable missing: run npx playwright install chromium" :
        /EPERM|Operation not permitted|bootstrap_check_in|mach_port/.test(message) ? "OS/sandbox permission denied while launching or running Chromium" :
          /browserType.launch|Target.*closed/.test(message) ? "Chromium launch or browser process failed" :
            /Timeout|timed out/.test(message) ? "Browser action, readiness, or assertion timed out" : "Smoke assertion or browser runtime check failed";
      console.log(`E2E diagnostic: ${category}`);
      const assertion = ["toHaveCount", "toHaveURL", "toBeVisible", "toHaveAttribute", "strict mode violation", "locator.click"].filter(name => message.includes(name));
      if (assertion.length) console.log(`E2E diagnostic: checks ${assertion.join(", ")}`);
      const network = message.match(/net::[A-Z_]+/);
      if (network) console.log(`E2E diagnostic: ${network[0]}`);
      for (const annotation of result.annotations) {
        if (annotation.type === "home-snapshot" && ["anonymous", "authenticated", "pending"].includes(annotation.description ?? "")) console.log(`E2E diagnostic: homepage snapshot ${annotation.description}`);
        if (annotation.type === "console-stencil" && (annotation.description ?? "").split(" ").every(word => diagnosticWords.has(word))) console.log(`E2E diagnostic: console ${annotation.description}`);
        if (annotation.type === "browser-signal" && /^(resource-(\d{3}|network|unknown)|keyword-(instant|navigation|validation|prefetch|fetch|cache|payload|server|client|router|redirect|promise|unload|permissions|blocked|stylesheet|script|nonce|404|401|500|503|chunk|retry|connection|socket|beforeunload|csp)|framework-redirect|connection-closed|react-renderers|react-hooks|react-render-update|websocket|serialization|source-map|unmounted|cors|request-boundary|runtime-properties|hydration|console|uncaught browser exception|hydration warning)$/.test(annotation.description ?? "")) console.log(`E2E diagnostic: browser ${annotation.description}`);
        if (annotation.type === "auth-stage" && new Set(["setup", "registration", "login", "dashboard", "cookies", "logout", "history", "cross-tab", "redirects", "outage", "recovery", "assertions", "validation", "rate-limit", "history-home", "history-dashboard", "history-back", "history-forward"]).has(annotation.description ?? "")) console.log(`E2E stage: ${annotation.description}`);
        if (annotation.type === "auth-check" && /^(toHaveCount|toHaveURL|toBeVisible|toBeHidden|toHaveText|toEqual|toBe|toBeDisabled|toContainText|strict mode violation|Timeout|assertion)$/.test(annotation.description ?? "")) console.log(`E2E diagnostic: ${annotation.description}`);
        if (annotation.type === "smoke-count" && /^\d+ headings; \d+ visible$/.test(annotation.description ?? "")) console.log(`E2E diagnostic: ${annotation.description}`);
        if (annotation.type === "smoke-stage" && safeStages.has(annotation.description ?? "")) console.log(`E2E stage: ${annotation.description}`);
      }
    }
  }
  onError() { console.log("E2E runner error; no raw exception or test data retained"); }
  onEnd(result: FullResult) { console.log(`E2E summary: passed=${this.counts.passed} failed=${this.counts.failed} skipped=${this.counts.skipped}`); console.log(`E2E run: ${result.status}`); }
}
