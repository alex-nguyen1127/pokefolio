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
const preview = (page: Page) => main(page).getByTestId("sealed-preview-status");
const sealedStatus = (page: Page) => main(page).getByTestId("sealed-status");
const account = (page: Page) => page.getByRole("navigation", { name: "Account" });

async function signIn(page: Page, credentials: { email: string; password: string }) {
  const form = page.locator("form:visible");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function setup(page: Page, auth: Auth, baseURL: string) {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  const user = (await (await page.request.get("/api/auth/me")).json()).id as string;
  const post = async (data: Record<string, unknown>) => {
    const response = await page.request.post(`/api/users/${user}/portfolio/transactions`, { headers: { Origin: baseURL }, data });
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

  // All shows up to four sealed matches above the card results.
  await page.goto("/dashboard/cards");
  await expect(preview(page)).toHaveText("5 sealed products, newest first");
  await expect(main(page).getByRole("region", { name: "Sealed products", exact: true }).getByRole("listitem")).toHaveCount(4);
  await expect(show(page, "All")).toBeChecked();
  await fits(page);
  // By keyboard: the arrows move between the three views.
  await show(page, "All").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL("/dashboard/cards?kind=card");
  await expect(main(page).getByRole("region", { name: "Sealed products", exact: true })).toHaveCount(0);
  await choose(page, "All");
  await field(page, "Card name").fill("booster");
  await main(page).getByRole("search", { name: "Cards" }).getByRole("button", { name: "Search", exact: true }).click();
  await expect(preview(page)).toHaveText("2 sealed products match");
  await expect(main(page).getByTestId("search-status")).toHaveText("No cards match your search.");
  await main(page).getByRole("link", { name: "See all sealed products" }).click();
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
  await expect(main(page).getByRole("alert")).toContainText("couldn’t load");
  await expect(main(page).getByTestId("search-status")).toHaveText("Page 1 of 2 · 30 cards");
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

test("portfolio-30 the sealed preview keeps one height, and a lost session returns to the whole search", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("assertions");
  const top = () => main(page).getByRole("heading", { name: "Results", exact: true }).evaluate(node => Math.round(node.getBoundingClientRect().top + window.scrollY));
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === "/api/sealed", async route => { await gate; await route.continue(); });
    await page.goto("/dashboard/cards?q=synthetic");
    await expect(main(page).getByTestId("search-status")).toHaveText("No cards match your search.");
    await expect(preview(page)).toHaveText("Searching sealed products…");
    const loading = await top();
    release();
    await expect(preview(page)).toHaveText("5 sealed products match");
    expect(await top(), `found ${width}`).toBe(loading);
    await fits(page);
    await page.unrouteAll();
    await page.goto("/dashboard/cards?q=testmon");
    await expect(preview(page)).toHaveText("No sealed products match your search.");
    await expect(main(page).getByTestId("search-status")).toHaveText("Page 1 of 2 · 30 cards");
    expect(await top(), `empty ${width}`).toBe(loading);
  }
  auth.allow("/api/sealed", 503);
  await page.route(url => url.pathname === "/api/sealed", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  const before = await top();
  await page.reload();
  await expect(main(page).getByRole("alert")).toContainText("couldn’t load sealed products");
  await expect(main(page).getByTestId("search-status")).toHaveText("Page 1 of 2 · 30 cards");
  expect(await top(), "error").toBe(before);
  await page.unrouteAll();

  const search = "/dashboard/cards?q=testmon&type=Water";
  await page.goto(search);
  await expect(preview(page)).toHaveText("No sealed products match your search.");
  await expect(main(page).getByTestId("search-status")).toHaveText(/cards/);
  auth.invalidate(credentials.email, "revoke");
  for (const path of ["/api/sealed", "/api/cards", "/api/auth/me"]) auth.allow(path, 401);
  auth.stage("redirects");
  await field(page, "Card name").fill("oddmon");
  await main(page).getByRole("search", { name: "Cards" }).getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: "/dashboard/cards?q=oddmon&type=Water" })}`);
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
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
