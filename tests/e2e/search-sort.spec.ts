import type { BrowserContext, Page } from "@playwright/test";
import { test, expect } from "./auth-fixtures";

// Sealed products, cards and list prices (scripts/e2e_sealed.py) are synthetic. Card images are
// answered here and every other external request is aborted and fails the test.
let blocked: string[] = [];
async function isolate(context: BrowserContext, baseURL: string) {
  await context.route(url => url.origin !== new URL(baseURL).origin, async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "images.example.test") {
      blocked.push(url.hostname);
      await route.abort();
    } else await route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="7"/>' });
  });
}
test.beforeEach(async ({ context, baseURL }) => { blocked = []; await isolate(context, baseURL!); });
test.afterEach(() => { expect(blocked).toEqual([]); });

const main = (page: Page) => page.locator("main:visible");
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
/** A radio is chosen by its visible name. */
const choose = (page: Page, name: "All" | "Cards" | "Sealed") => main(page).locator("label").filter({ hasText: new RegExp(`^${name}$`) }).click();
const heading = (page: Page, name: string) => main(page).getByRole("heading", { level: 1, name });
const fits = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const listed = (page: Page) => main(page).getByTestId("search-status");
const results = (page: Page) => main(page).getByRole("region", { name: "Search results" });
const sealedStatus = (page: Page) => main(page).getByTestId("sealed-status");

async function signIn(page: Page, credentials: { email: string; password: string }) {
  const form = page.locator("form:visible");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

const tiles = (page: Page, region = "Search results") => main(page).getByRole("region", { name: region, exact: true }).getByRole("listitem");
const sortBy = (page: Page, name: string) => field(page, "Sort by").selectOption({ label: name });
const scrolled = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

test("portfolio-37 a sort orders cards and sealed products together through pages, reload, Back and sign-in", async ({ page, auth }) => {
  const credentials = await auth.seed();
  auth.stage("redirects");
  const deep = "/dashboard/cards?q=synthetic&sort=price_desc";
  await page.goto(deep);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: deep })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL(deep);
  auth.stage("assertions");
  const requests: string[] = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (/^\/api\/(search|cards|sealed)$/.test(pathname)) requests.push(pathname);
  });
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(deep);
    await expect(listed(page)).toHaveText("Page 1 of 2 · 34 cards and 5 sealed products");
    await expect(tiles(page)).toHaveCount(24);
    await expect(tiles(page).nth(0)).toContainText("Oddmon Noimage");
    await expect(tiles(page).nth(0)).toContainText("$200.00");
    await expect(tiles(page).nth(1)).toContainText("Synthetic Booster Box");
    await expect(tiles(page).nth(1)).toContainText("Sealed");
    await expect(tiles(page).nth(2)).toContainText("Testmon 28");
    await expect(main(page).getByRole("link", { name: /Testmon 25 / })).toContainText("From $75.00");
    await fits(page);
    if (process.env.SORT_SHOTS) await page.screenshot({ path: `${process.env.SORT_SHOTS}/sorted-${width}.png`, fullPage: true });
  }
  await button(page, "Next").click();
  await expect(page).toHaveURL(`${deep.replace("&sort", "&page=2&sort")}`);
  await expect(listed(page)).toHaveText("Page 2 of 2 · 34 cards and 5 sealed products");
  await expect(tiles(page)).toHaveCount(15);
  // Unpriced last, and never as $0.
  await expect(tiles(page).nth(14)).toContainText("Price unavailable");
  await expect(main(page).getByText("$0.00")).toHaveCount(0);
  await page.reload();
  await expect(listed(page)).toHaveText("Page 2 of 2 · 34 cards and 5 sealed products");
  await expect(field(page, "Sort by")).toHaveValue("price_desc");
  await results(page).getByRole("link", { name: /Testmon 01 / }).click();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL(/page=2&sort=price_desc$/);
  await expect(listed(page)).toHaveText("Page 2 of 2 · 34 cards and 5 sealed products");

  await sortBy(page, "Price: low to high");
  await expect(page).toHaveURL("/dashboard/cards?q=synthetic&sort=price_asc");
  await expect(tiles(page).nth(0)).toContainText("Oddmon Broken");
  await results(page).getByRole("link", { name: /Synthetic Booster Pack/ }).click();
  await expect(heading(page, "Synthetic Booster Pack")).toBeVisible();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards?q=synthetic&sort=price_asc");
  await expect(tiles(page).nth(0)).toContainText("Oddmon Broken");
  await sortBy(page, "Card number");
  await expect(tiles(page).nth(0)).toContainText("Testmon 01");
  await expect(tiles(page).nth(1)).toContainText("Oddmon Noimage");
  expect(new Set(requests)).toEqual(new Set(["/api/search"]));
  await sortBy(page, "Best match");
  await expect(page).toHaveURL("/dashboard/cards?q=synthetic");
  await expect(listed(page)).toHaveText("Page 1 of 2 · 34 cards and 5 sealed products");
  await expect(tiles(page)).toHaveCount(29);
});

test("portfolio-38 Cards and Sealed sort their own lists and card filters hide sealed products", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/dashboard/cards?kind=card&q=testmon");
  await expect(listed(page)).toHaveText("Page 1 of 2 · 30 cards");
  await sortBy(page, "Price: high to low");
  await expect(page).toHaveURL("/dashboard/cards?kind=card&q=testmon&sort=price_desc");
  await expect(tiles(page).nth(0)).toContainText("$84.00");
  await fits(page);
  await choose(page, "Sealed");
  await expect(page).toHaveURL("/dashboard/cards?kind=sealed&q=testmon&sort=price_desc");
  await expect(sealedStatus(page)).toHaveText("No sealed products match your search.");
  await button(page, "Clear").click();
  await expect(page).toHaveURL("/dashboard/cards?kind=sealed");
  await sortBy(page, "Price: low to high");
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 5 products");
  await expect(tiles(page, "Sealed results")).toHaveText([/Booster Pack/, /Synthetic Tin/, /Elite Trainer/, /Booster Box/, /Unpriced Collection.*Price unavailable/]);
  await expect(field(page, "Sort by").locator("option")).toHaveCount(4);
  await fits(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await fits(page);
  await tiles(page, "Sealed results").first().getByRole("link").click();
  await main(page).getByRole("link", { name: /^Back to/ }).click();
  await expect(page).toHaveURL("/dashboard/cards?kind=sealed&sort=price_asc");
  await expect(tiles(page, "Sealed results")).toHaveCount(5);
  await page.goto("/dashboard/cards?q=synthetic&type=Water&sort=name");
  await expect(main(page).getByText(/sealed products aren’t shown/)).toBeVisible();
  await expect(listed(page)).toHaveText("Page 1 of 2 · 30 cards");
});

test("portfolio-39 Back to a sorted list keeps the scroll position, waits for the session, and retries", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  await page.setViewportSize({ width: 360, height: 740 });
  for (const [view, region, name] of [
    ["/dashboard/cards?q=synthetic&sort=name", "Search results", /Testmon 10 /],
    ["/dashboard/cards?kind=sealed&sort=name", "Sealed results", /Synthetic Unpriced Collection/],
  ] as const) {
    await page.goto(view);
    const count = region === "Sealed results" ? 5 : 24;
    await expect(tiles(page, region)).toHaveCount(count);
    await expect(main(page).getByText(/^Loading (sets|filters)…$/)).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    const tile = tiles(page, region).getByRole("link", { name });
    await tile.evaluate(node => node.scrollIntoView({ block: "center" }));
    const before = await scrolled(page);
    expect(before).toBeGreaterThan(200);
    await tile.click();
    await expect(main(page).getByRole("link", { name: /^Back to/ })).toBeVisible();
    // The search is held back: the list is there without its new answer.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === "/api/search", async route => { await gate; await route.continue().catch(() => {}); });
    await page.goBack();
    await expect(tiles(page, region)).toHaveCount(count);
    await expect.poll(async () => Math.abs(await scrolled(page) - before)).toBeLessThan(300);
    release();
    await page.unrouteAll({ behavior: "wait" });
  }

  // Returning to the tab: hidden until the session is checked, nothing asked meanwhile.
  await page.goto("/dashboard/cards?q=synthetic&sort=name");
  await expect(tiles(page)).toHaveCount(24);
  await page.waitForLoadState("networkidle");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname === "/api/auth/me", async route => { await gate; await route.continue(); });
  const sent: string[] = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && pathname !== "/api/auth/me") sent.push(pathname);
  });
  const checking = page.waitForRequest(request => new URL(request.url()).pathname === "/api/auth/me");
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
  await checking;
  await expect(page.getByRole("link", { name: /Testmon 10 / })).toBeHidden();
  expect(sent).toEqual([]);
  release();
  await expect(tiles(page)).toHaveCount(24);
  await page.unrouteAll({ behavior: "wait" });

  auth.allow("/api/search", 503);
  await page.route(url => url.pathname === "/api/search", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await sortBy(page, "Price: high to low");
  await expect(main(page).getByRole("alert")).toContainText("temporarily unavailable");
  await expect(tiles(page)).toHaveCount(0);
  await page.unrouteAll();
  await main(page).getByRole("button", { name: /^Try again/ }).click();
  await expect(tiles(page).nth(0)).toContainText("Oddmon Noimage");

  auth.invalidate(credentials.email, "revoke");
  for (const path of ["/api/search", "/api/auth/me"]) auth.allow(path, 401);
  auth.stage("redirects");
  await sortBy(page, "Name: A to Z");
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: "/dashboard/cards?q=synthetic&sort=name" })}`);
});
