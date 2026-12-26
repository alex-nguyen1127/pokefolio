import { test, expect } from "./auth-fixtures";

// Dev and production start from an empty build directory here, so a damaged
// development cache is covered by scripts/test_app_runner.py instead.
test("portfolio-23 signed-in pages stay still instead of reloading themselves", async ({ page, auth }) => {
  await auth.login(page, await auth.seed());
  for (const path of ["/dashboard", "/dashboard/cards", "/dashboard/transactions", "/dashboard/analytics"]) {
    await page.goto(path);
    await expect(page.locator("main:visible").getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const repeated: string[] = [];
    const record = (request: { url(): string; headers(): Record<string, string>; isNavigationRequest(): boolean }) => {
      const { pathname } = new URL(request.url());
      if (request.isNavigationRequest() || request.headers().rsc || pathname === "/api/auth/me") repeated.push(pathname);
    };
    page.on("request", record);
    // Nothing should happen, so there is no event to wait for.
    await page.waitForTimeout(3_000);
    page.off("request", record);
    expect(repeated, path).toEqual([]);
  }
});
