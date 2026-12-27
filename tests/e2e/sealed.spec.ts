import type { BrowserContext, Page } from "@playwright/test";
import { test, expect } from "./auth-fixtures";

// Sealed products (scripts/e2e_sealed.py) and cards are synthetic. Card images are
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

type Auth = Parameters<Parameters<typeof test>[2]>[0]["auth"];
const main = (page: Page) => page.locator("main:visible");
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const show = (page: Page, name: "All" | "Cards" | "Sealed") => main(page).getByRole("radio", { name, exact: true });
/** A radio is chosen by its visible name. */
const choose = (page: Page, name: "All" | "Cards" | "Sealed") => main(page).locator("label").filter({ hasText: new RegExp(`^${name}$`) }).click();
const heading = (page: Page, name: string) => main(page).getByRole("heading", { level: 1, name });
const fact = (page: Page, region: string, label: string) =>
  main(page).getByRole("region", { name: region }).locator(`dt:text-is("${label}") + dd`).first();
const fits = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const listed = (page: Page) => main(page).getByTestId("search-status");
const results = (page: Page) => main(page).getByRole("region", { name: "Search results" });
const sealedStatus = (page: Page) => main(page).getByTestId("sealed-status");
const account = (page: Page) => page.getByRole("navigation", { name: "Account" });

async function signIn(page: Page, credentials: { email: string; password: string }) {
  const form = page.locator("form:visible");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** The browser's local date, which the pages send. */
const localDay = (page: Page) => page.evaluate(() => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
});

async function setup(page: Page, auth: Auth, baseURL: string) {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  const user = (await (await page.request.get("/api/auth/me")).json()).id as string;
  const post = async (data: Record<string, unknown>) => {
    const response = await page.request.post(`/api/users/${user}/portfolio/transactions`, { headers: { Origin: baseURL }, data: { traded_on: await localDay(page), ...data } });
    expect(response.status()).toBe(201);
    return (await response.json()).id as string;
  };
  return { credentials, user, post };
}

async function findPull(page: Page, name: string) {
  await field(page, "Pulled card name").fill(name);
  await button(page, "Find card").click();
  await main(page).getByRole("button", { name: new RegExp(name) }).click();
  await expect(field(page, "Price per card (USD)")).toHaveValue("0.00");
  await expect(main(page).getByText("Loading printings…")).toHaveCount(0);
}

test("portfolio-24 all, cards and sealed search keep their view through reload, Back and sign-in", async ({ page, auth }) => {
  const credentials = await auth.seed();
  auth.stage("redirects");
  const deep = "/dashboard/cards?kind=sealed&q=synthetic&type=Tin";
  await page.goto(deep);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: deep })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL(deep);
  await expect(heading(page, "Browse sealed products")).toBeVisible();
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 1 product");
  await expect(field(page, "Product type")).toHaveValue("Tin");

  auth.stage("assertions");
  await page.setViewportSize({ width: 360, height: 740 });
  await field(page, "Product type").selectOption("");
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 5 products");
  await field(page, "Sealed set").selectOption({ label: "Synthetic Old Set" });
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 2 products");
  await expect(main(page).getByRole("link", { name: /Synthetic Unpriced Collection/ })).toContainText("Price unavailable");
  await fits(page);
  await page.reload();
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 2 products");
  // Back renders the page again from the server, which empties a box typed in too
  // early: the sets and types are asked for again only by that new page.
  const rendered = page.waitForResponse(response => new URL(response.url()).pathname === "/api/sealed/filters");
  await page.goBack();
  await rendered;
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 5 products");
  await field(page, "Product or set name").fill("nothing");
  await button(page, "Search").click();
  await expect(sealedStatus(page)).toHaveText("No sealed products match your search.");

  // All is one list; nothing is asked for until there is enough to search.
  await page.goto("/dashboard/cards");
  await expect(listed(page)).toHaveText("Enter at least 2 characters or choose a filter to search.");
  await page.goto("/dashboard/cards?q=synthetic");
  // "synthetic" is a word of both card sets' names, so their 34 cards are found too.
  await expect(listed(page)).toHaveText("Page 1 of 2 · 34 cards and 5 sealed products");
  await expect(results(page).getByRole("listitem")).toHaveCount(29);
  await expect(results(page).getByRole("link", { name: /^Sealed/ })).toHaveCount(5);
  await expect(show(page, "All")).toBeChecked();
  await fits(page);
  // By keyboard: the arrows move between the three views.
  await show(page, "All").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL("/dashboard/cards?kind=card&q=synthetic");
  await expect(listed(page)).toHaveText("Page 1 of 2 · 34 cards");
  await expect(results(page).getByRole("link", { name: /^Sealed/ })).toHaveCount(0);
  // Only sealed products have "booster".
  await field(page, "Card name").fill("booster");
  await main(page).getByRole("search", { name: "Cards" }).getByRole("button", { name: "Search", exact: true }).click();
  await expect(listed(page)).toHaveText("No cards match your search.");
  await expect(results(page).getByRole("link", { name: /^Sealed/ })).toHaveCount(0);
  await choose(page, "All");
  await field(page, "Card name").fill("booster");
  await main(page).getByRole("search", { name: "Cards" }).getByRole("button", { name: "Search", exact: true }).click();
  await expect(listed(page)).toHaveText("Page 1 of 1 · 2 sealed products");
  await results(page).getByRole("link", { name: /Synthetic Booster Box/ }).click();
  await expect(heading(page, "Synthetic Booster Box")).toBeVisible();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards?q=booster");
  await expect(listed(page)).toHaveText("Page 1 of 1 · 2 sealed products");
  await choose(page, "Sealed");
  await expect(page).toHaveURL("/dashboard/cards?kind=sealed&q=booster");
  await expect(sealedStatus(page)).toHaveText("Page 1 of 1 · 2 products");
  await main(page).getByRole("link", { name: /Synthetic Booster Box/ }).click();
  await expect(heading(page, "Synthetic Booster Box")).toBeVisible();
  await expect(fact(page, "Prices", "Market")).toHaveText("$120.00");
  await fits(page);
  await main(page).getByRole("link", { name: "Back to sealed products", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards?kind=sealed&q=booster");

  // A first download that is not finished, and a failing source, are both explained.
  await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ json: { products: [], page: 1, page_size: 24, total: 0, first_download_complete: false } }));
  await page.reload();
  await expect(main(page).getByText(/first download of sealed products isn’t finished/)).toBeVisible();
  auth.allow("/api/sealed", 503);
  await page.unrouteAll();
  await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await page.goto("/dashboard/cards?q=testmon");
  await expect(main(page).getByRole("alert")).toContainText("couldn’t load sealed products");
  await expect(listed(page)).toHaveText("Page 1 of 2 · 30 cards");
});

test("portfolio-25 buy, open and add pulls, then every page shows the same numbers", async ({ page, auth, baseURL }) => {
  const { user, post } = await setup(page, auth, baseURL!);
  await post({ sealed_product_id: "sealed-pack", type: "BUY", quantity: 1, price_per_unit: "4.00" });
  auth.stage("assertions");
  auth.allow(`/api/users/${user}/portfolio/sealed/sealed-box`, 404); // Not traded yet.
  await page.goto("/dashboard/sealed/sealed-box");
  await button(page, "Buy").click();
  await expect(main(page).getByText("Market price: $120.00")).toBeVisible();
  await field(page, "Quantity").fill("1");
  await field(page, "Price per product (USD)").fill("50.00");
  await button(page, "Save").click();
  await expect(main(page).getByText("Transaction saved.")).toBeVisible();
  await button(page, "Opened").click();
  await expect(main(page).getByText(/counts as spent/)).toBeVisible();
  await expect(field(page, "Price per product (USD)")).toHaveCount(0);
  await button(page, "Save opening").click();
  await findPull(page, "Testmon 21");
  await button(page, "Save pulled card").click();
  const saved = main(page).getByTestId("pulls-saved");
  await expect(saved).toContainText("1 × Testmon 21");
  await findPull(page, "Testmon 22");
  await button(page, "Save pulled card").click();
  await expect(saved.getByRole("listitem")).toHaveCount(2);
  await button(page, "Done").click();
  await main(page).getByRole("link", { name: "View your holding" }).click();
  await expect(page).toHaveURL("/dashboard/holdings/sealed/sealed-box");
  await expect(fact(page, "Numbers", "Quantity")).toHaveText("0");
  await expect(fact(page, "Numbers", "Realized profit")).toHaveText("-$50.00 loss");
  await expect(main(page).getByRole("list", { name: /Cards pulled on/ }).getByRole("listitem")).toHaveCount(2);

  await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
  // Two pulls at $4.50 and the unopened pack at $4.25.
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$13.25");
  await expect(fact(page, "Totals", "Realized profit")).toHaveText("-$50.00 loss");
  await choose(page, "Sealed");
  await expect(page).toHaveURL("/dashboard?kind=sealed");
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$4.25");
  await expect(button(page, "Refresh prices")).toHaveCount(0);
  await choose(page, "Cards");
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$9.00");
  await page.goBack();
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$4.25");
  await page.reload();
  await expect(show(page, "Sealed")).toBeChecked();

  await page.goto("/dashboard/analytics");
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$13.25");
  await expect(fact(page, "Summary", "Opened cost")).toHaveText("$50.00");
  await expect(main(page).getByRole("region", { name: "Cards versus sealed" })).toContainText("$9.00");
  await choose(page, "Sealed");
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$4.25");

  await account(page).getByRole("link", { name: "History", exact: true }).click();
  await expect(main(page).getByText(/^Opened 1 × Synthetic Booster Box/).first()).toBeVisible();
  await expect(main(page).getByText(/^Pulled from Synthetic Booster Box/)).toHaveCount(2);
  auth.allow(`/api/users/${user}/transactions/${await openingId(page, user)}`, 409);
  await main(page).getByRole("button", { name: /^Delete ?: Opened/ }).click();
  await button(page, "Delete transaction").click();
  await expect(main(page).getByTestId("history-notice")).toContainText("Delete those pulls first");
  for (const name of ["Testmon 21", "Testmon 22"]) {
    await main(page).getByRole("button", { name: new RegExp(`^Delete ?: Buy 1 × ${name}`) }).click();
    await button(page, "Delete transaction").click();
    await expect(main(page).getByRole("button", { name: new RegExp(`^Delete ?: Buy 1 × ${name}`) })).toHaveCount(0);
  }
  await main(page).getByRole("button", { name: /^Delete ?: Opened/ }).click();
  await button(page, "Delete transaction").click();
  await expect(main(page).getByText(/^Opened 1 ×/)).toHaveCount(0);
  await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$124.25");
});

async function openingId(page: Page, user: string): Promise<string> {
  return (await (await page.request.get(`/api/users/${user}/portfolio/history?type=OPEN`)).json()).transactions[0].id;
}

test("portfolio-26 sealed pages need a session and work at phone width by keyboard", async ({ page, auth, baseURL, playwright }) => {
  const { credentials, post } = await setup(page, auth, baseURL!);
  await post({ sealed_product_id: "sealed-etb", type: "BUY", quantity: 2, price_per_unit: "40.00" });
  auth.stage("redirects");
  const anonymous = await playwright.request.newContext({ baseURL });
  for (const path of ["/dashboard/sealed/sealed-etb?q=elite", "/dashboard/holdings/sealed/sealed-etb", "/dashboard?kind=sealed"]) {
    const body = await (await anonymous.get(path)).text();
    expect(body.includes(`/login?${new URLSearchParams({ next: path })}`)).toBe(true);
    expect(body.includes("Synthetic Elite")).toBe(false);
  }
  await anonymous.dispose();

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/dashboard/holdings/sealed/sealed-etb");
  await expect(heading(page, "Synthetic Elite Trainer Box")).toBeVisible();
  await expect(fact(page, "Numbers", "Value")).toHaveText("$91.00");
  await button(page, "Sell").focus();
  await page.keyboard.press("Enter");
  await expect(main(page).getByRole("heading", { name: /^Record a sale/ })).toBeFocused();
  await expect(main(page).getByText("2 owned")).toBeVisible();
  await fits(page);
  await button(page, "Cancel").focus();
  await page.keyboard.press("Enter");
  await expect(button(page, "Sell")).toBeFocused();
  for (const [path, title] of [["/dashboard/holdings/sealed/missing", "No holding found"], ["/dashboard/sealed/missing", "Product not found"]]) {
    auth.allow(path.includes("holdings") ? `/api/users/${await userId(page)}/portfolio/sealed/missing` : "/api/sealed/missing", 404);
    await page.goto(path);
    await expect(heading(page, title)).toBeVisible();
  }

  const view = "/dashboard/holdings/sealed/sealed-etb";
  await page.goto(view);
  await expect(fact(page, "Numbers", "Quantity")).toHaveText("2");
  await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$91.00");
  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/me", 401);
  await page.goBack();
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: view })}`);
  expect((await page.locator("body").innerText()).includes("Synthetic Elite")).toBe(false);
  await signIn(page, credentials);
  await expect(page).toHaveURL(view);
  await expect(heading(page, "Synthetic Elite Trainer Box")).toBeVisible();
});

async function userId(page: Page): Promise<string> {
  return (await (await page.request.get("/api/auth/me")).json()).id;
}

test("portfolio-27 an unconfirmed pull is not sent again, and Back shows what was saved", async ({ page, auth, baseURL }) => {
  const { user, post } = await setup(page, auth, baseURL!);
  await post({ sealed_product_id: "sealed-tin", type: "BUY", quantity: 1, price_per_unit: "18.00" });
  await post({ sealed_product_id: "sealed-tin", type: "OPEN", quantity: 1 });
  auth.stage("assertions");
  await page.goto("/dashboard/holdings/sealed/sealed-tin");
  await button(page, "Add pulled cards to opening 1, of " + await today(page)).click();
  await findPull(page, "Testmon 23");
  let posts = 0;
  const path = `/api/users/${user}/portfolio/transactions`;
  auth.allow(path, "network");
  // The server saves it, and the answer is lost.
  await page.route(url => url.pathname === path, async route => { posts++; await route.fetch(); await route.abort(); });
  await button(page, "Save pulled card").click();
  await expect(main(page).getByRole("alert")).toContainText("may have been saved");
  await expect(main(page).getByRole("list", { name: /Cards pulled on/ }).getByRole("listitem")).toHaveCount(1);
  await expect(button(page, "Save pulled card")).toHaveAttribute("aria-disabled", "true");
  await field(page, "Quantity").press("Enter");
  expect(posts).toBe(1);
  await button(page, "Cancel").click();
  await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(fact(page, "Totals", "Portfolio value")).toHaveText("$4.50");
  await page.goBack();
  await expect(main(page).getByRole("list", { name: /Cards pulled on/ }).getByRole("listitem")).toHaveCount(1);
  await expect(main(page).getByRole("heading", { name: "Add the cards you pulled" })).toHaveCount(0);
});

const today = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date()));

test("portfolio-29 every pull match is reachable, openings are told apart and analytics shows them", async ({ page, auth, baseURL }) => {
  const { user, post } = await setup(page, auth, baseURL!);
  await post({ sealed_product_id: "sealed-pack", type: "BUY", quantity: 2, price_per_unit: "4.00" });
  await post({ sealed_product_id: "sealed-pack", type: "OPEN", quantity: 1 });
  await post({ sealed_product_id: "sealed-pack", type: "OPEN", quantity: 1 });
  auth.stage("assertions");
  // Nothing owned and nothing sold: the loss still shows, in All and in Sealed.
  for (const path of ["/dashboard/analytics", "/dashboard/analytics?kind=sealed"]) {
    await page.goto(path);
    await expect(fact(page, "Summary", "Realized profit")).toHaveText("-$8.00 loss");
    await expect(fact(page, "Summary", "Opened cost")).toHaveText("$8.00");
  }
  await page.goto("/dashboard");
  await expect(main(page).getByText(/Realized profit so far/)).toContainText("-$8.00 loss");
  await expect(main(page).getByText(/You don’t own any cards or sealed products/)).toBeVisible();

  await page.goto("/dashboard/holdings/sealed/sealed-pack");
  const adder = button(page, "Add pulled cards to opening 2, of " + await today(page));
  await adder.click();
  await field(page, "Pulled card name").fill("testmon");
  await button(page, "Find card").click();
  const found = main(page).getByTestId("pull-search-status");
  await expect(found).toHaveText("Page 1 of 2 · 30 cards");
  const pages = main(page).getByRole("navigation", { name: "Pulled card pages" });
  await pages.getByRole("button", { name: "Next", exact: true }).click();
  await expect(found).toHaveText("Page 2 of 2 · 30 cards");
  await expect(main(page).getByRole("button", { name: /Testmon 30/ })).toBeVisible();
  await field(page, "Pulled card set").selectOption({ label: "Synthetic Old Set" });
  await expect(found).toHaveText("No cards match your search.");
  await field(page, "Pulled card set").selectOption({ label: "Synthetic New Set" });
  await expect(found).toHaveText("Page 1 of 2 · 30 cards");
  await button(page, "Done").click();
  await expect(adder).toBeFocused();

  // A card whose printings cannot be loaded is not saved without one.
  await adder.click();
  await field(page, "Pulled card name").fill("Testmon 26");
  await button(page, "Find card").click();
  let posts = 0;
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/portfolio/transactions")) posts++; });
  const id = (await (await page.request.get("/api/cards?q=Testmon+26")).json()).cards[0].id as string;
  auth.allow(`/api/cards/${id}`, 503);
  await page.route(url => url.pathname === `/api/cards/${id}`, route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }), { times: 2 });
  await main(page).getByRole("button", { name: /Testmon 26/ }).click();
  await expect(main(page).getByRole("alert")).toContainText("couldn’t load this card’s printings");
  await button(page, "Save pulled card").click();
  await expect(main(page).getByText(/Choose a printing, or load/)).toBeVisible();
  expect(posts).toBe(0);
  await page.unrouteAll();
  await button(page, "Retry printings").click();
  await expect(field(page, "Printing")).toHaveValue("reverse-holofoil");
  await button(page, "Save pulled card").click();
  await expect(main(page).getByTestId("pulls-saved")).toContainText("Testmon 26 (Reverse holofoil)");
  expect(user).toBeTruthy();
});

test("portfolio-30 the list appears once, survives a failure, and a lost session returns to the whole search", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  const items = results(page).getByRole("listitem");
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === "/api/sealed", async route => { await gate; await route.continue(); });
    await page.goto("/dashboard/cards?q=booster");
    await expect(listed(page)).toHaveText("Searching sealed products…");
    await expect(items).toHaveCount(0);
    release();
    await expect(listed(page)).toHaveText("Page 1 of 1 · 2 sealed products");
    await expect(items).toHaveCount(2);
    await fits(page);
    await page.unrouteAll();
  }
  auth.allow("/api/sealed", 503);
  await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await page.goto("/dashboard/cards?q=testmon");
  await expect(main(page).getByRole("alert")).toContainText("couldn’t load sealed products");
  await expect(listed(page)).toHaveText("Page 1 of 2 · 30 cards");
  await expect(items).toHaveCount(24);
  await page.unrouteAll();
  await button(page, "Try again for sealed products").click();
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await expect(items).toHaveCount(24);

  const search = "/dashboard/cards?q=testmon&type=Water";
  await page.goto(search);
  await expect(main(page).getByText(/sealed products aren’t shown/)).toBeVisible();
  // Every request of this page is answered before the session ends.
  await expect(listed(page)).toHaveText("Page 1 of 2 · 30 cards");
  await expect(main(page).getByText(/^Loading (sets|filters)…$/)).toHaveCount(0);
  auth.invalidate(credentials.email, "revoke");
  for (const path of ["/api/cards", "/api/auth/me"]) auth.allow(path, 401);
  auth.stage("redirects");
  await field(page, "Card name").fill("oddmon");
  await main(page).getByRole("search", { name: "Cards" }).getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: "/dashboard/cards?q=oddmon&type=Water" })}`);
});

test("portfolio-32 All alternates and pages both sources, and a product leads back to the same page", async ({ page, auth, baseURL }) => {
  const credentials = await auth.seed();
  // The real cards, beside 30 made-up products: a second page of each.
  const product = (n: number) => ({ id: "sealed-box", name: `Made-up Product ${n}`, type: "Tin", set_id: null, set_name: "Synthetic New Set", image_url: null, market_price: null, price_updated_at: null });
  await page.route(url => url.pathname === "/api/sealed", route => {
    const number = Number(new URL(route.request().url()).searchParams.get("page") ?? "1");
    return route.fulfill({ json: { products: Array.from({ length: number === 1 ? 24 : 6 }, (_, n) => product(n + (number - 1) * 24 + 1)), page: number, page_size: 24, total: 30, first_download_complete: true } });
  });
  auth.stage("redirects");
  const search = "/dashboard/cards?q=testmon&page=2";
  const detail = "/dashboard/sealed/sealed-box?from=all&q=testmon&page=2";
  await page.goto(detail);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: detail })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL(detail);
  auth.stage("assertions");
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL(search);
  await expect(listed(page)).toHaveText("Page 2 of 2 · 30 cards and 30 sealed products");
  const items = results(page).getByRole("listitem");
  await expect(items).toHaveCount(12);
  await expect(items.nth(0)).toContainText("Testmon 25");
  await expect(items.nth(1)).toContainText("Made-up Product 25");
  await expect(items.nth(2)).toContainText("Testmon 26");
  const sizes = await items.evaluateAll(nodes => new Set(nodes.map(node => `${Math.round(node.getBoundingClientRect().width)}x${Math.round(node.getBoundingClientRect().height)}`)).size);
  expect(sizes).toBe(1);

  // By keyboard: from the Search button on to the tiles, in the order shown.
  await main(page).getByRole("button", { name: "Clear", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(results(page).getByRole("link", { name: /Testmon 25/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(results(page).getByRole("link", { name: /^Sealed ?Made-up Product 25 / })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Synthetic Booster Box")).toBeVisible();
  auth.allow(`/api/users/${await userId(page)}/portfolio/sealed/sealed-box`, 404); // Not traded yet.
  await button(page, "Buy").click();
  await field(page, "Price per product (USD)").fill("1.00");
  await button(page, "Save").click();
  await expect(main(page).getByText("Transaction saved.")).toBeVisible();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL(search);
  await expect(listed(page)).toHaveText("Page 2 of 2 · 30 cards and 30 sealed products");
  await page.reload();
  await expect(items).toHaveCount(12);
  await results(page).getByRole("button", { name: "Previous", exact: true }).click();
  await expect(listed(page)).toHaveText("Page 1 of 2 · 30 cards and 30 sealed products");
  await expect(items).toHaveCount(48);
  expect(baseURL).toBeTruthy();
});

const made = (count: number) => ({
  products: Array.from({ length: count }, (_, n) => ({ id: "sealed-box", name: `Made-up Product ${n + 1}`, type: "Tin", set_id: null, set_name: "Synthetic New Set", image_url: null, market_price: null, price_updated_at: null }))
    .map((item, n) => ({ ...item, id: n ? `made-${n}` : item.id })),
  page: 1, page_size: 24, total: count, first_download_complete: true,
});

/** Holds /api/sealed until released; ``answer`` then replaces the real one. */
async function holdSealed(page: Page, answer?: object) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname === "/api/sealed", async route => {
    await gate;
    await (answer ? route.fulfill({ json: answer }) : route.continue()).catch(() => {});
  });
  return release;
}

test("portfolio-33 Back to All keeps the scroll position on a phone, as Cards does", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  await page.setViewportSize({ width: 360, height: 740 });
  const scrolled = () => page.evaluate(() => Math.round(window.scrollY));
  /** Opens a tile from the middle of the list and comes Back; how far off is the page? */
  async function offset(view: string, listCount: number) {
    await page.unrouteAll();
    await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ json: made(24) }));
    await page.goto(view);
    await expect(results(page).getByRole("listitem")).toHaveCount(listCount);
    await expect(main(page).getByText(/^Loading (sets|filters)…$/)).toHaveCount(0);
    const tile = results(page).getByRole("link", { name: /Testmon 10/ });
    await tile.evaluate(node => node.scrollIntoView({ block: "center" }));
    const before = await scrolled();
    expect(before).toBeGreaterThan(1500);
    await tile.click();
    await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 10" })).toBeVisible();
    // The products are held back: the list is there without their new answer.
    await page.unrouteAll();
    const release = await holdSealed(page, made(24));
    await page.goBack();
    await expect(results(page).getByRole("listitem")).toHaveCount(listCount);
    await expect.poll(async () => Math.abs(await scrolled() - before)).toBeLessThan(300);
    // Settled once the signed-in header is back above the list.
    await expect(page.getByRole("button", { name: "Sign out", exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(async () => { const first = await scrolled(); await page.waitForTimeout(250); return first === await scrolled(); }).toBe(true);
    const moved = await scrolled() - before;
    release();
    await expect(results(page).getByRole("listitem")).toHaveCount(listCount);
    expect(await scrolled() - before).toBe(moved);
    return moved;
  }
  const cards = await offset("/dashboard/cards?kind=card&q=testmon", 24);
  const all = await offset("/dashboard/cards?q=testmon", 48);
  expect(Math.abs(all - cards)).toBeLessThanOrEqual(2);
});

test("portfolio-35 Back to Sealed keeps the scroll position, as Cards does", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  auth.allow("/api/sealed/made-15", 404); // The made-up product has no page of its own.
  const scrolled = () => page.evaluate(() => Math.round(window.scrollY));
  const items = (region: string) => main(page).getByRole("region", { name: region, exact: true }).getByRole("listitem");
  /** Opens a tile further down the list and comes Back; how far off is the page? */
  async function offset(view: string, region: string, name: RegExp) {
    await page.unrouteAll();
    await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ json: made(24) }));
    await page.goto(view);
    await expect(items(region)).toHaveCount(24);
    await expect(main(page).getByText(/^Loading (sets|filters)…$/)).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    const tile = items(region).getByRole("link", { name });
    await tile.evaluate(node => node.scrollIntoView({ block: "center" }));
    const before = await scrolled();
    expect(before).toBeGreaterThan(500);
    await tile.click();
    await expect(main(page).getByRole("link", { name: /^Back to/ })).toBeVisible();
    // The products are held back: the list is there without their new answer.
    await page.unrouteAll();
    const release = await holdSealed(page, made(24));
    await page.goBack();
    await expect(items(region)).toHaveCount(24);
    // Settled once the signed-in header is back above the list.
    await expect(page.getByRole("button", { name: "Sign out", exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(async () => { const first = await scrolled(); await page.waitForTimeout(250); return first === await scrolled(); }).toBe(true);
    const moved = await scrolled() - before;
    release();
    await expect(items(region)).toHaveCount(24);
    expect(await scrolled() - before).toBe(moved);
    return moved;
  }
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const cards = await offset("/dashboard/cards?kind=card&q=testmon", "Search results", /Testmon 16/);
    const sealed = await offset("/dashboard/cards?kind=sealed", "Sealed results", /Made-up Product 16 /);
    expect(Math.abs(sealed - cards), `${width}: sealed ${sealed}, cards ${cards}`).toBeLessThanOrEqual(2);
  }
});

test("portfolio-34 retries keep the list, a late page offers page 1, and a sealed 401 returns to the search", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  const items = results(page).getByRole("listitem");
  auth.allow("/api/sealed", 503);
  await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await page.goto("/dashboard/cards?q=testmon");
  await expect(items).toHaveCount(24);
  await page.unrouteAll();
  const release = await holdSealed(page, made(2));
  await button(page, "Try again for sealed products").click();
  await expect(listed(page)).toHaveText("Searching sealed products…");
  await expect(items).toHaveCount(24);
  release();
  await expect(items).toHaveCount(26);
  await page.unrouteAll();

  // Cards fail on a page past the end of the products.
  auth.allow("/api/cards", 503);
  await page.route(url => url.pathname === "/api/cards", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await page.goto("/dashboard/cards?q=booster&page=3");
  await expect(listed(page)).toHaveText("No sealed products on page 3.");
  await expect(button(page, "Try again")).toBeVisible();
  await page.unrouteAll();
  await button(page, "Go to page 1").click();
  await expect(listed(page)).toHaveText("Page 1 of 1 · 2 sealed products");
  await expect(main(page).getByText(/^Loading (sets|filters)…$/)).toHaveCount(0);

  // The session ends after the cards have answered and before the products have.
  const search = "/dashboard/cards?q=testmon&page=2";
  const late = await holdSealed(page);
  await page.goto(search);
  await expect(listed(page)).toHaveText("Searching sealed products…");
  await expect(main(page).getByText(/^Loading (sets|filters)…$/)).toHaveCount(0);
  auth.invalidate(credentials.email, "revoke");
  for (const path of ["/api/sealed", "/api/auth/me"]) auth.allow(path, 401);
  auth.stage("redirects");
  late();
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: search })}`);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await signIn(page, credentials);
  await expect(page).toHaveURL(search);
  await expect(listed(page)).toHaveText("Page 2 of 2 · 30 cards");
});

test("portfolio-36 a set's name finds its cards beside its sealed products", async ({ page, auth, baseURL }) => {
  const { user, post } = await setup(page, auth, baseURL!);
  await post({ sealed_product_id: "sealed-tin", type: "BUY", quantity: 1, price_per_unit: "18.00" });
  await post({ sealed_product_id: "sealed-tin", type: "OPEN", quantity: 1 });
  auth.stage("assertions");
  const items = results(page).getByRole("listitem");
  await page.goto("/dashboard/cards?q=synthetic+old");
  await expect(main(page).getByText("Card or set name, at least 2 characters, or choose a filter.")).toBeVisible();
  await expect(listed(page)).toHaveText("Page 1 of 1 · 4 cards and 2 sealed products");
  await expect(items).toHaveCount(6);
  await expect(items.nth(0)).toContainText("Oddmon Noimage");
  await expect(items.nth(1)).toContainText("Sealed");
  await expect(items.nth(2)).toContainText("Oddmon Broken");
  await choose(page, "Cards");
  await expect(listed(page)).toHaveText("Page 1 of 1 · 4 cards");
  // Both sets have "synthetic": the newer one first, over two pages.
  await page.goto("/dashboard/cards?kind=card&q=synthetic");
  await expect(listed(page)).toHaveText("Page 1 of 2 · 34 cards");
  await expect(items.first()).toContainText("Testmon 01");
  await results(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(listed(page)).toHaveText("Page 2 of 2 · 34 cards");
  await expect(items).toHaveCount(10);
  await expect(items.nth(6)).toContainText("Oddmon Noimage");

  await page.goto("/dashboard/holdings/sealed/sealed-tin");
  await button(page, "Add pulled cards to opening 1, of " + await today(page)).click();
  await field(page, "Pulled card name").fill("synthetic old");
  await button(page, "Find card").click();
  await expect(main(page).getByTestId("pull-search-status")).toHaveText("Page 1 of 1 · 4 cards");

  auth.allow("/api/sealed", 503);
  await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await page.goto("/dashboard/cards?kind=sealed&q=synthetic+old");
  await expect(main(page).getByRole("alert")).toContainText("We couldn’t load sealed products.");
  await expect(main(page)).not.toContainText("your portfolio data");
  await page.unrouteAll();
  expect(user).toBeTruthy();
});

const LONG = "W".repeat(120);

test("portfolio-31 long unbroken names fit a phone screen on every new and changed page", async ({ page, auth, baseURL }) => {
  const { post } = await setup(page, auth, baseURL!);
  const card = (await (await page.request.get("/api/cards?q=Testmon+27")).json()).cards[0].id as string;
  await post({ sealed_product_id: "sealed-box", type: "BUY", quantity: 3, price_per_unit: "50.00" });
  const opening = await post({ sealed_product_id: "sealed-box", type: "OPEN", quantity: 1 });
  await post({ card_id: card, type: "BUY", quantity: 1, price_per_unit: "0.00", opened_from: opening });
  await post({ sealed_product_id: "sealed-box", type: "SELL", quantity: 1, price_per_unit: "80.00" });
  auth.stage("assertions");
  await page.setViewportSize({ width: 360, height: 740 });
  const images = new Set<object>();
  page.on("request", request => { if (new URL(request.url()).hostname === "images.example.test") images.add(request); });
  page.on("requestfinished", request => images.delete(request));
  page.on("requestfailed", request => images.delete(request));
  // The real answers, with every name made long.
  await page.route(url => /^\/api\/(cards|sealed|users)/.test(url.pathname), async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/"(card_name|name|set_name|product_type)":"[^"]*"/g, `"$1":"${LONG}"`);
    await route.fulfill({ response, body });
  });
  const long = () => expect(main(page).getByText(LONG).filter({ visible: true }).first()).toBeVisible();
  const width = async (name: string) => {
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), name).toBeLessThanOrEqual(0);
  };
  for (const path of ["/dashboard/cards?q=synthetic", "/dashboard/cards?kind=sealed", "/dashboard", "/dashboard/analytics", "/dashboard/sealed/sealed-box"]) {
    await page.goto(path); await long(); await width(path);
  }
  await button(page, "Sell").click();
  await expect(main(page).getByText(/owned$/)).toBeVisible();
  await width("sale form");
  await page.goto("/dashboard/transactions"); await long(); await width("history");
  await main(page).getByRole("button", { name: /^Delete ?: Opened/ }).click();
  await width("delete question");
  await page.goto("/dashboard/holdings/sealed/sealed-box"); await long(); await width("holding");
  await main(page).getByRole("button", { name: /^Add pulled cards/ }).click();
  await field(page, "Pulled card name").fill("Testmon 27");
  await button(page, "Find card").click();
  await expect(main(page).getByRole("button", { name: new RegExp(LONG) })).toBeVisible();
  await width("pull search");
  await main(page).getByRole("button", { name: new RegExp(LONG) }).click();
  await expect(main(page).getByText("Loading printings…")).toHaveCount(0);
  await width("pull fields");
  await button(page, "Save pulled card").click();
  await expect(main(page).getByTestId("pulls-saved")).toContainText(LONG);
  await width("saved pulls");
  // Removing the made-up answers while an image is still being answered makes its handler fail.
  await expect.poll(async () => { await page.waitForTimeout(500); return images.size; }).toBe(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
