import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, latch } from "./auth-fixtures";

// Card data is synthetic (scripts/e2e_cards.py); every price is $4.50 and
// "Oddmon Unpriced" has none. Images are answered here and every other external
// request is aborted and fails the test.
const IMAGE_HOST = "images.example.test";
const PIXEL = '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#6ee7b7"/></svg>';
let blocked: string[] = [];

async function isolate(context: BrowserContext, baseURL: string) {
  await context.route(url => url.origin !== new URL(baseURL).origin, async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== IMAGE_HOST) { blocked.push(url.hostname); await route.abort(); }
    else await route.fulfill({ status: 200, contentType: "image/svg+xml", body: PIXEL });
  });
}
test.beforeEach(async ({ context, baseURL }) => { blocked = []; await isolate(context, baseURL!); });
test.afterEach(() => { expect(blocked).toEqual([]); });

type Auth = Parameters<Parameters<typeof test>[2]>[0]["auth"];
type Credentials = { email: string; password: string };
const main = (page: Page) => page.locator("main:visible");
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const holdings = (page: Page) => main(page).getByTestId("holdings-status");
const historyStatus = (page: Page) => main(page).getByTestId("history-status");
const fact = (page: Page, region: string, name: string) =>
  main(page).getByRole("region", { name: region, exact: true }).locator("dl div").filter({ has: page.getByText(name, { exact: true }) }).locator("dd");

/** The browser's local date, some days back. */
const localDay = (page: Page, back = 0) => page.evaluate(days => {
  const now = new Date(); now.setDate(now.getDate() - days);
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
}, back);

/** A signed-in synthetic user, the saved synthetic cards, and a way to seed transactions. */
async function setup(page: Page, auth: Auth, baseURL: string) {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  const user = (await (await page.request.get("/api/auth/me")).json()).id as string;
  const cards = new Map<string, string>();
  for (const query of ["q=testmon", "q=testmon&page=2", "q=oddmon"]) {
    for (const card of (await (await page.request.get(`/api/cards?${query}`)).json()).cards) cards.set(card.name, card.id);
  }
  const card = (name: string) => cards.get(name)!;
  /** Opening a card saves its price. */
  const price = async (name: string) => { expect((await page.request.get(`/api/cards/${card(name)}`)).status()).toBe(200); };
  const record = async (name: string, type: "BUY" | "SELL", quantity: number, amount: string, more: Record<string, string> = {}) => {
    const response = await page.request.post(`/api/users/${user}/transactions`, {
      headers: { Origin: baseURL }, data: { card_id: card(name), type, quantity, price_per_unit: amount, ...more },
    });
    expect(response.status()).toBe(201);
  };
  return { credentials, user, card, price, record };
}

async function trade(page: Page, quantity: string, amount: string, date?: string) {
  await field(page, "Quantity").fill(quantity);
  await field(page, "Price per card (USD)").fill(amount);
  if (date) await field(page, "Date").fill(date);
  await button(page, "Save").click();
}

async function signIn(page: Page, credentials: Credentials) {
  const form = page.locator("form:visible");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

const account = (page: Page) => page.getByRole("navigation", { name: "Account" });
const goTo = (page: Page, name: "Dashboard" | "History") => account(page).getByRole("link", { name, exact: true }).click();

test("portfolio-01 buying from the card page and selling from the holding page give exact numbers", async ({ page, auth, baseURL }) => {
  const { user, card, price } = await setup(page, auth, baseURL!);
  await price("Testmon 01");
  auth.allow(`/api/users/${user}/portfolio/${card("Testmon 01")}`, 404); // Not traded yet.
  await expect(main(page).getByRole("heading", { name: "Your portfolio starts here" })).toBeVisible();

  await page.goto(`/dashboard/cards/${card("Testmon 01")}`);
  await button(page, "Buy").click();
  await expect(field(page, "Date")).toHaveValue(await localDay(page));
  await expect(main(page).getByText("Market price: $4.50")).toBeVisible();
  await expect(field(page, "Price per card (USD)")).toHaveValue("");
  await field(page, "Printing").selectOption("reverse-holofoil");
  const earlier = await localDay(page, 30);
  await trade(page, "2", "75.00", earlier);
  await expect(main(page).getByText("Transaction saved.")).toBeVisible();
  await button(page, "Buy").click();
  await field(page, "Printing").selectOption("reverse-holofoil");
  await trade(page, "1", "85.00", await localDay(page, 20));
  await expect(main(page).getByText("Transaction saved.")).toBeVisible();

  auth.stage("assertions");
  await main(page).getByRole("link", { name: "View your holding" }).click();
  // The card page has the same heading, so wait for the address first.
  await expect(page).toHaveURL(`/dashboard/holdings/${card("Testmon 01")}`);
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 01" })).toBeVisible();
  await button(page, "Sell").click();
  await expect(field(page, "Printing").locator("option")).toHaveText(["Reverse holofoil (3 owned)"]);
  await trade(page, "1", "100");
  const region = "Reverse holofoil";
  await expect(fact(page, region, "Quantity")).toHaveText("2");
  await expect(fact(page, region, "Average cost")).toHaveText("$78.33");
  await expect(fact(page, region, "Cost")).toHaveText("$156.67");
  await expect(fact(page, region, "Realized profit")).toHaveText("+$21.67 profit");
  await expect(fact(page, region, "Value")).toHaveText("$9.00");
  await expect(main(page).getByRole("listitem")).toHaveCount(3);
  // The chosen date is shown as entered, with no time-zone shift.
  const shown = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(Date.parse(earlier));
  await expect(main(page).getByText(`Buy 2 × Testmon 01 (Reverse holofoil) at $75.00 each on ${shown}`)).toBeVisible();

  await goTo(page, "Dashboard");
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$9.00");
  await expect(fact(page, "Totals", "Unrealized profit")).toHaveText("-$147.67 loss");
  await expect(fact(page, "Totals", "Realized profit")).toHaveText("+$21.67 profit");
});

test("portfolio-02 overselling, backdated sales, bad input and future dates are refused", async ({ page, auth, baseURL }) => {
  const { user, card, record } = await setup(page, auth, baseURL!);
  await record("Testmon 02", "BUY", 2, "10.00", { traded_on: await localDay(page, 5) });
  await page.goto(`/dashboard/holdings/${card("Testmon 02")}`);
  await button(page, "Sell").click();
  let posts = 0;
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/transactions")) posts++; });
  await trade(page, "0", "1.234", await localDay(page, -1));
  await expect(field(page, "Quantity")).toBeFocused();
  for (const label of ["Quantity", "Price per card (USD)", "Date"]) await expect(field(page, label)).toHaveAttribute("aria-invalid", "true");
  expect(posts).toBe(0);

  auth.stage("validation");
  auth.allow(`/api/users/${user}/transactions`, 409);
  await trade(page, "3", "20", await localDay(page));
  await expect(main(page).getByRole("alert")).toContainText("don’t own enough copies");
  await trade(page, "1", "20", await localDay(page, 10)); // Before the purchase.
  await expect(main(page).getByRole("alert")).toContainText("don’t own enough copies");
  await trade(page, "2", "20", await localDay(page, 5));
  await expect(main(page).getByText("Transaction saved.")).toBeVisible();
  await expect(fact(page, "Not specified", "Quantity")).toHaveText("0");
  await expect(fact(page, "Not specified", "Realized profit")).toHaveText("+$20.00 profit");
  await button(page, "Sell").click();
  await expect(main(page).getByText("You don’t own any copies of this card to sell.")).toBeVisible();
  await expect(button(page, "Save")).toBeDisabled();
});

test("portfolio-03 delete is refused while sales depend on it, then updates every number, also after Back", async ({ page, auth, baseURL }) => {
  const { user, record, price } = await setup(page, auth, baseURL!);
  await price("Testmon 04");
  await record("Testmon 04", "BUY", 2, "3.00", { printing: "reverse-holofoil", traded_on: await localDay(page, 3) });
  await record("Testmon 04", "SELL", 1, "5.00", { printing: "reverse-holofoil" });
  await page.goto("/dashboard");
  await expect(fact(page, "Totals", "Realized profit")).toHaveText("+$2.00 profit");
  await goTo(page, "History");
  await expect(historyStatus(page)).toHaveText("Page 1 of 1 · 2 transactions");

  const rows = main(page).getByRole("listitem");
  const dialog = main(page).getByRole("alertdialog");
  await rows.nth(1).getByRole("button", { name: /^Delete/ }).click();
  await expect(dialog).toContainText("Buy 2 × Testmon 04");
  await expect(button(page, "Cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(rows.nth(1).getByRole("button", { name: /^Delete/ })).toBeFocused();

  auth.stage("validation");
  const saved = await (await page.request.get(`/api/users/${user}/portfolio/history`)).json();
  auth.allow(`/api/users/${user}/transactions/${saved.transactions[1].id}`, 409);
  await rows.nth(1).getByRole("button", { name: /^Delete/ }).click();
  await button(page, "Delete transaction").click();
  await expect(main(page).getByTestId("history-notice")).toContainText("later sales depend");
  await expect(rows).toHaveCount(2);

  await rows.nth(0).getByRole("button", { name: /^Delete/ }).click();
  await button(page, "Delete transaction").click();
  await expect(main(page).getByTestId("history-notice")).toHaveText("Transaction deleted.");
  await expect(historyStatus(page)).toHaveText("Page 1 of 1 · 1 transaction");
  await expect(main(page).getByRole("heading", { name: "Transactions", exact: true })).toBeFocused();

  auth.stage("history-back");
  await page.goBack();
  await expect(page).toHaveURL("/dashboard");
  await expect(fact(page, "Totals", "Realized profit")).toHaveText("$0.00 no change");
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$9.00");
});

test("portfolio-04 each printing has its own numbers, and unpriced copies are never zero", async ({ page, auth, baseURL }) => {
  const { user, card, record, price } = await setup(page, auth, baseURL!);
  await price("Testmon 05");
  await record("Testmon 05", "BUY", 1, "1.00", { printing: "reverse-holofoil" });
  await record("Testmon 05", "BUY", 3, "2.00");
  await record("Oddmon Unpriced", "BUY", 1, "7.00");
  await page.goto("/dashboard");
  await expect(holdings(page)).toHaveText("Page 1 of 1 · 3 holdings");
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$4.50");
  await expect(main(page).getByText("2 holdings have no market price")).toContainText("$13.00");
  await expect(main(page).getByRole("table").getByRole("row").filter({ hasText: "Oddmon Unpriced" })).toContainText("Unavailable");

  await main(page).getByRole("table").getByRole("link", { name: "Testmon 05" }).first().click();
  await expect(fact(page, "Reverse holofoil", "Value")).toHaveText("$4.50");
  await expect(fact(page, "Not specified", "Value")).toHaveText("Unavailable");
  await expect(fact(page, "Not specified", "Cost")).toHaveText("$6.00");
  await main(page).getByRole("link", { name: "Card page" }).click();
  await expect(page).toHaveURL(`/dashboard/cards/${card("Testmon 05")}`);

  auth.stage("assertions");
  auth.allow(`/api/users/${user}/portfolio/unknown-card`, 404);
  await page.goto("/dashboard/holdings/unknown-card");
  await expect(main(page).getByRole("heading", { name: "No holding found" })).toBeVisible();
});

test("portfolio-05 history filters and pages survive reload and Back", async ({ page, auth, baseURL }) => {
  const { record } = await setup(page, auth, baseURL!);
  for (let n = 0; n < 22; n++) await record("Testmon 06", "BUY", 1, "1.00", { traded_on: await localDay(page, 40 + n) });
  await record("Testmon 07", "BUY", 1, "1.00");
  await record("Testmon 07", "SELL", 1, "2.00");
  await page.goto("/dashboard/transactions");
  await expect(historyStatus(page)).toHaveText("Page 1 of 2 · 24 transactions");
  await button(page, "Next").click();
  await expect(historyStatus(page)).toHaveText("Page 2 of 2 · 24 transactions");
  await expect(main(page).getByRole("listitem")).toHaveCount(4);
  await page.reload();
  await expect(historyStatus(page)).toHaveText("Page 2 of 2 · 24 transactions");

  auth.stage("history");
  await field(page, "Type").selectOption("SELL");
  await button(page, "Apply filters").click();
  await expect(historyStatus(page)).toHaveText("Page 1 of 1 · 1 transaction");
  await expect(page).toHaveURL("/dashboard/transactions?type=SELL");
  await field(page, "Card, set or number").fill("testmon 06");
  await button(page, "Apply filters").click();
  await expect(historyStatus(page)).toHaveText("No transactions match these filters.");
  await button(page, "Clear").click();
  await field(page, "From date").fill(await localDay(page, 41));
  await field(page, "To date").fill(await localDay(page, 40));
  await button(page, "Apply filters").click();
  await expect(historyStatus(page)).toHaveText("Page 1 of 1 · 2 transactions");
  await page.goBack();
  await expect(page).toHaveURL("/dashboard/transactions");
  await expect(field(page, "From date")).toHaveValue("");
  await expect(historyStatus(page)).toHaveText("Page 1 of 2 · 24 transactions");
  await page.goto("/dashboard/transactions?page=9");
  await button(page, "Go to page 1").click();
  await expect(historyStatus(page)).toHaveText("Page 1 of 2 · 24 transactions");
});

test("portfolio-06 dashboard search, set, sort and pages are correct and survive reload, Back and sign-in", async ({ page, auth, baseURL }) => {
  const { credentials, record } = await setup(page, auth, baseURL!);
  for (let n = 1; n <= 25; n++) await record(`Testmon ${String(n).padStart(2, "0")}`, "BUY", n, "1.00");
  await record("Oddmon Unpriced", "BUY", 99, "1.00");
  await page.goto("/dashboard");
  await expect(holdings(page)).toHaveText("Page 1 of 2 · 26 holdings");
  const first = main(page).getByRole("table").locator("tbody tr").first();
  await field(page, "Sort by").selectOption("quantity");
  await expect(first).toContainText("Oddmon Unpriced");
  await field(page, "Order").selectOption("asc");
  await expect(first).toContainText("Testmon 01");
  await button(page, "Next").click();
  const second = "/dashboard?sort=quantity&order=asc&page=2";
  await expect(page).toHaveURL(second);
  await expect(holdings(page)).toHaveText("Page 2 of 2 · 26 holdings");
  await expect(first).toContainText("Testmon 25");
  await page.reload();
  await expect(holdings(page)).toHaveText("Page 2 of 2 · 26 holdings");

  auth.stage("history");
  await field(page, "Set").selectOption({ label: "Synthetic Old Set" });
  await expect(holdings(page)).toHaveText("Page 1 of 1 · 1 holding");
  await page.goBack();
  await expect(page).toHaveURL(second);
  await expect(first).toContainText("Testmon 25");
  await field(page, "Search holdings").fill("testmon 1");
  await field(page, "Search holdings").press("Enter");
  await expect(holdings(page)).toHaveText("Page 1 of 1 · 10 holdings");
  const searched = "/dashboard?q=testmon+1&sort=quantity&order=asc";
  await expect(page).toHaveURL(searched);
  await field(page, "Search holdings").fill("nothing here");
  await button(page, "Search").click();
  await expect(holdings(page)).toHaveText("No holdings match your search.");

  auth.stage("redirects");
  await page.context().clearCookies();
  await page.goto(searched);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: searched })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL(searched);
  await expect(holdings(page)).toHaveText("Page 1 of 1 · 10 holdings");
  await expect(field(page, "Search holdings")).toHaveValue("testmon 1");
});

test("portfolio-07 refresh updates more than one batch and then every number", async ({ page, auth, baseURL }) => {
  const { record } = await setup(page, auth, baseURL!);
  for (let n = 1; n <= 30; n++) await record(`Testmon ${String(n).padStart(2, "0")}`, "BUY", 1, "1.00", {});
  let batches = 0;
  page.on("request", request => { if (request.url().endsWith("/refresh-prices")) batches++; });
  await page.goto("/dashboard");
  await expect(holdings(page)).toHaveText("Page 1 of 2 · 30 holdings");
  await button(page, "Refresh prices").click();
  // Cards that other scenarios opened today are not due again.
  await expect(main(page).getByTestId("refresh-status")).toHaveText(/^Prices updated for \d+ cards\.$/);
  expect(batches).toBe(2);
  await expect(button(page, "Refresh prices")).toBeFocused();
});

test("portfolio-08 empty, failed and retried pages are explained", async ({ page, auth, baseURL }) => {
  const { user } = await setup(page, auth, baseURL!);
  await expect(main(page).getByRole("heading", { name: "Your portfolio starts here" })).toBeVisible();
  await goTo(page, "History");
  await expect(historyStatus(page)).toHaveText("You have no transactions yet.");

  auth.stage("outage");
  for (const path of [`/api/users/${user}/portfolio`, `/api/users/${user}/portfolio/history`]) {
    auth.allow(path, 503);
    const matches = (url: URL) => url.pathname === path;
    await page.route(matches, route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
    await page.goto(path.endsWith("history") ? "/dashboard/transactions" : "/dashboard");
    await expect(main(page).getByRole("alert")).toContainText("couldn’t load your portfolio");
    await page.unroute(matches);
    await button(page, "Try again").click();
    await expect(main(page).getByRole("alert")).toHaveCount(0);
  }
  await expect(historyStatus(page)).toHaveText("You have no transactions yet.");
  await main(page).getByRole("link", { name: "Find cards to add" }).click();
  await expect(page).toHaveURL("/dashboard/cards");
});

test("portfolio-09 signed-out visitors get no portfolio content and return after login", async ({ page, auth, baseURL, playwright }) => {
  const { credentials, card, record } = await setup(page, auth, baseURL!);
  await record("Testmon 08", "BUY", 1, "1234.00");
  const paths = ["/dashboard?sort=name", `/dashboard/holdings/${card("Testmon 08")}`, "/dashboard/transactions?type=BUY"];
  auth.stage("redirects");
  const anonymous = await playwright.request.newContext({ baseURL });
  for (const path of paths) {
    for (const headers of [{}, { RSC: "1" }] as Record<string, string>[]) {
      const response = await anonymous.get(path, { headers, maxRedirects: 0 });
      const body = await response.text();
      expect({ path, amount: body.includes("$1,234") || body.includes("1234.00"), email: body.includes(credentials.email), card: body.includes("Testmon") })
        .toEqual({ path, amount: false, email: false, card: false });
    }
  }
  await anonymous.dispose();
  for (const path of paths) {
    await page.context().clearCookies();
    await page.goto(path);
    await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: path })}`);
    await signIn(page, credentials);
    await expect(page).toHaveURL(path);
    await expect(main(page).getByText("Testmon 08").first()).toBeAttached();
  }
});

test("portfolio-10 a revoked session shows nothing on kept pages or after Back", async ({ page, auth, baseURL }) => {
  const { credentials, record } = await setup(page, auth, baseURL!);
  await record("Testmon 09", "BUY", 1, "1.00");
  await page.goto("/dashboard");
  await expect(holdings(page)).toHaveText("Page 1 of 1 · 1 holding");
  await goTo(page, "History");
  await expect(historyStatus(page)).toHaveText("Page 1 of 1 · 1 transaction");

  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/me", 401);
  auth.stage("history-back");
  await page.goBack();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
  for (const move of [() => page.goForward(), () => page.goBack()]) {
    await move();
    await expect(page.getByText("Testmon 09").filter({ visible: true })).toHaveCount(0);
    await expect(page.getByText(credentials.email).filter({ visible: true })).toHaveCount(0);
  }
});

test("portfolio-11 the form and delete work by keyboard, and every page fits 360px", async ({ page, auth, baseURL }) => {
  const { card, record, price } = await setup(page, auth, baseURL!);
  await price("Testmon 10");
  await record("Testmon 10", "BUY", 1, "123456.00", { printing: "reverse-holofoil" });
  await page.setViewportSize({ width: 360, height: 700 });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await page.goto("/dashboard");
  await expect(main(page).getByRole("list", { name: "Your holdings" })).toBeVisible();
  expect(await fits()).toBe(true);

  await page.goto(`/dashboard/holdings/${card("Testmon 10")}`);
  await button(page, "Buy").focus();
  await page.keyboard.press("Enter");
  await expect(main(page).getByRole("heading", { name: "Record a purchase: Testmon 10" })).toBeFocused();
  await expect(field(page, "Quantity")).toBeVisible();
  await page.keyboard.press("Tab"); // Type
  await page.keyboard.press("Tab"); // Printing
  await page.keyboard.press("Tab");
  await expect(field(page, "Quantity")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("2");
  await page.keyboard.press("Tab");
  await page.keyboard.type("5.50");
  expect(await fits()).toBe(true);
  await page.keyboard.press("Enter");
  await expect(main(page).getByText("Transaction saved.")).toBeVisible();
  await expect(button(page, "Buy")).toBeFocused();

  await goTo(page, "History");
  await expect(historyStatus(page)).toHaveText("Page 1 of 1 · 2 transactions");
  await main(page).getByRole("listitem").first().getByRole("button", { name: /^Delete/ }).focus();
  await page.keyboard.press("Enter");
  expect(await fits()).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(button(page, "Delete transaction")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main(page).getByTestId("history-notice")).toHaveText("Transaction deleted.");
});

test("portfolio-12 Cancel, Buy and Sell cannot replace a form that is still saving", async ({ page, auth, baseURL }) => {
  const { user, card, price } = await setup(page, auth, baseURL!);
  await price("Testmon 11");
  auth.allow(`/api/users/${user}/portfolio/${card("Testmon 11")}`, 404); // Not traded yet.
  const path = `/api/users/${user}/transactions`;
  const rows = async () => (await (await page.request.get(path)).json()).total as number;
  let posts = 0;
  let gate = latch();
  await page.route(url => url.pathname === path, async route => {
    if (route.request().method() === "POST") { posts++; await gate.promise; }
    await route.continue();
  });
  for (const [count, address] of [[1, `/dashboard/cards/${card("Testmon 11")}`], [2, `/dashboard/holdings/${card("Testmon 11")}`]] as const) {
    gate = latch();
    await page.goto(address);
    await button(page, "Buy").click();
    await field(page, "Price per card (USD)").fill("2.00");
    await button(page, "Save").click();
    await expect(button(page, "Saving…")).toBeFocused();
    auth.stage("assertions");
    for (const name of ["Cancel", "Buy", "Sell"]) {
      await expect(button(page, name)).toBeDisabled();
      await button(page, name).click({ force: true });
    }
    await page.keyboard.press("Escape");
    await expect(main(page).getByRole("heading", { name: "Record a purchase: Testmon 11" })).toBeVisible();
    await expect(field(page, "Price per card (USD)")).toHaveValue("2.00");
    gate.release();
    await expect(main(page).getByText("Transaction saved.")).toBeVisible();
    expect(posts).toBe(count);
    expect(await rows()).toBe(count);
  }
});
