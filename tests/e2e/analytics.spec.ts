import type { BrowserContext, Page } from "@playwright/test";
import { test, expect } from "./auth-fixtures";

// Card data is synthetic (scripts/e2e_cards.py); every price is $4.50 and
// "Oddmon Unpriced" has none. Images are answered here and every other external
// request is aborted and fails the test. Prices are saved as the test runs, so
// there is only ever one day of them here; longer histories are covered by
// backend/tests/test_analytics_*.py and scripts/test_analytics.mjs.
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
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const region = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });
const fact = (page: Page, area: string, name: string) =>
  region(page, area).locator("dl div").filter({ has: page.getByText(name, { exact: true }) }).locator("dd");
const account = (page: Page) => page.getByRole("navigation", { name: "Account" });
const goTo = (page: Page, name: "Dashboard" | "History" | "Analytics") => account(page).getByRole("link", { name, exact: true }).click();
const chart = (page: Page, title: string) => region(page, "Performance").locator("figure").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
const rows = (page: Page, title: string) => chart(page, title).getByRole("table").locator("tbody tr");
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** Resolves when each request has been answered; start it before what sends them. */
const answers = (page: Page, ...paths: RegExp[]) => Promise.all(paths.map(path =>
  page.waitForResponse(response => path.test(new URL(response.url()).pathname))));
const ANALYTICS = [/\/analytics\/performance$/, /\/analytics\/breakdown$/];

async function open(page: Page, query = "") {
  const loaded = answers(page, ...ANALYTICS);
  await page.goto(`/dashboard/analytics${query}`);
  await loaded;
  await expect(main(page).getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
}

/** A signed-in synthetic user, the saved synthetic cards, and a way to seed transactions. */
async function setup(page: Page, auth: Auth, baseURL: string) {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  const user = (await (await page.request.get("/api/auth/me")).json()).id as string;
  const cards = new Map<string, string>();
  for (const query of ["q=testmon", "q=oddmon"]) {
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

async function signIn(page: Page, credentials: Credentials) {
  const form = page.locator("form:visible");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** The browser's local date, some days back, as sent and as shown. */
const localDay = (page: Page, back = 0) => page.evaluate(days => {
  const now = new Date(); now.setDate(now.getDate() - days);
  const sent = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
  return { sent, shown: new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(Date.parse(sent)) };
}, back);

test.describe("ahead of UTC", () => {
  test.use({ timezoneId: "Pacific/Kiritimati" });

  test("portfolio-13 analytics matches the dashboard, in the browser's time zone, with tables", async ({ page, auth, baseURL }) => {
    const { price, record } = await setup(page, auth, baseURL!);
    for (const name of ["Testmon 01", "Testmon 04"]) await price(name);
    const earlier = await localDay(page, 10);
    await record("Testmon 01", "BUY", 3, "10.00", { printing: "reverse-holofoil", traded_on: earlier.sent });
    await record("Testmon 01", "SELL", 1, "12.00", { printing: "reverse-holofoil" });
    await record("Testmon 04", "BUY", 1, "1.00", { printing: "reverse-holofoil" });

    auth.stage("assertions");
    const loaded = answers(page, /\/portfolio$/);
    await page.goto("/dashboard");
    await loaded;
    const value = await fact(page, "Totals", "Portfolio value").innerText();
    const unrealized = await fact(page, "Totals", "Unrealized profit").innerText();
    const realized = await fact(page, "Totals", "Realized profit").innerText();
    expect([value, unrealized, realized]).toEqual(["$13.50", "-$7.50 loss", "+$2.00 profit"]);

    const sent = page.waitForRequest(/\/analytics\/performance\?/);
    const figures = answers(page, ...ANALYTICS);
    await goTo(page, "Analytics");
    expect(new URL((await sent).url()).searchParams.get("tz")).toBe("Pacific/Kiritimati");
    await figures;
    await expect(account(page).getByRole("link", { name: "Analytics", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(fact(page, "Summary", "Portfolio value")).toHaveText(value);
    await expect(fact(page, "Summary", "Unrealized profit")).toHaveText(unrealized);
    await expect(fact(page, "Summary", "Realized profit")).toHaveText(realized);
    await expect(fact(page, "Summary", "Total cost")).toHaveText("$21.00");
    await expect(fact(page, "Summary", "Total profit")).toHaveText("-$5.50 loss");

    await button(page, "Show as table: Value against cost").click();
    await button(page, "Show as table: Profit").click();
    await expect(rows(page, "Value against cost")).toHaveCount(11);
    const today = await localDay(page);
    await expect(rows(page, "Value against cost").first().locator("th, td")).toHaveText([earlier.shown, "Unavailable", "$30.00", "None priced", "No", "1"]);
    await expect(rows(page, "Value against cost").last().locator("th, td")).toHaveText([today.shown, value, "$21.00", "$21.00", "No", "0"]);
    await expect(rows(page, "Profit").last().locator("th, td")).toHaveText([today.shown, "-$5.50 loss", realized, "No", "0"]);
    await expect(region(page, "Allocation")).toContainText("Synthetic New Set100.0% · $13.50");
    await expect(region(page, "Best and worst").getByRole("list", { name: "Best" })).toContainText("+$3.50 profit · +350.0%");
    await expect(region(page, "Best and worst").getByRole("list", { name: "Worst" })).toContainText("-$11.00 loss · -55.0%");
    await expect(region(page, "Sales by realized profit")).toContainText("+$2.00 profit");
  });
});

test("portfolio-14 range, split and ranking survive reload, Back and signing in again", async ({ page, auth, baseURL }) => {
  const { credentials, card, price, record } = await setup(page, auth, baseURL!);
  await price("Testmon 01");
  await record("Testmon 01", "BUY", 1, "2.00", { printing: "reverse-holofoil" });
  await open(page);

  auth.stage("assertions");
  const pressed = async (...names: string[]) => {
    for (const name of names) await expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
  };
  await pressed("1 year", "Set", "Percentage");
  const ranged = answers(page, ANALYTICS[0]);
  await button(page, "3 months").click();
  await ranged;
  await button(page, "Rarity").click();
  await button(page, "Dollars").click();
  const view = "/dashboard/analytics?range=3m&split=rarity&rank=amount";
  await expect(page).toHaveURL(view);
  await expect(region(page, "Allocation")).toContainText("Sparkly Rare100.0%");

  let loaded = answers(page, ...ANALYTICS);
  await page.reload();
  await loaded;
  await pressed("3 months", "Rarity", "Dollars");
  // Let each Back finish before leaving: Next's router can lose the next one otherwise.
  loaded = answers(page, ...ANALYTICS);
  await page.goBack();
  await expect(page).toHaveURL("/dashboard/analytics?range=3m&split=rarity");
  await loaded;
  await pressed("Percentage", "Rarity");

  await main(page).getByRole("link", { name: "Testmon 01" }).first().click();
  await expect(page).toHaveURL(`/dashboard/holdings/${card("Testmon 01")}`);
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 01" })).toBeVisible();
  loaded = answers(page, ...ANALYTICS);
  await page.goBack();
  await loaded;
  await pressed("3 months", "Rarity");

  await page.context().clearCookies();
  await page.goto(view);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: view })}`);
  loaded = answers(page, ...ANALYTICS);
  await signIn(page, credentials);
  await expect(page).toHaveURL(view);
  await loaded;
  await pressed("3 months", "Rarity", "Dollars");
});

test("portfolio-15 nothing owned, no saved price, refresh and a failed load are explained", async ({ page, auth, baseURL }) => {
  const { user, price, record } = await setup(page, auth, baseURL!);
  await open(page);
  await expect(main(page).getByRole("heading", { name: "Your portfolio starts here" })).toBeVisible();
  await expect(region(page, "Performance")).toHaveCount(0);

  // A trade without a printing has no price of its own, so a refresh could not help.
  await record("Testmon 01", "BUY", 1, "2.00");
  let checked = answers(page, /\/portfolio$/);
  await open(page);
  await checked;
  await expect(region(page, "Prices")).toContainText("A price needs a printing, and none of your holdings has one.");
  await expect(button(page, "Refresh prices")).toHaveCount(0);
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("Unavailable");
  await expect(region(page, "Summary")).toContainText("Cost of priced holdings: None priced.");

  // With a printing but no saved price yet, the refresh is offered. The API will not
  // record a printing before it has a price, so the spec supplies the printing.
  const portfolio = (url: URL) => url.pathname === `/api/users/${user}/portfolio`;
  await page.route(portfolio, async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, holdings: body.holdings.map((item: object) => ({ ...item, printing: "reverse-holofoil" })) } });
  });
  checked = answers(page, /\/portfolio$/);
  await open(page);
  await checked;
  await expect(region(page, "Prices")).toContainText("No saved price yet.");
  const reloaded = answers(page, /\/refresh-prices$/, /\/portfolio$/, ...ANALYTICS);
  await button(page, "Refresh prices").click();
  await reloaded;
  // Another scenario may already have checked this card today.
  await expect(main(page).getByTestId("refresh-status")).toHaveText(/^(Prices updated for 1 card\.|No cards were due for a price check\.)$/);
  await page.unroute(portfolio);
  await price("Testmon 01");
  await record("Testmon 01", "BUY", 1, "2.00", { printing: "reverse-holofoil" });
  await open(page);
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$4.50");
  await expect(main(page).getByText("Only one day of prices so far")).toBeVisible();
  await expect(chart(page, "Value against cost").locator('circle[data-dot="value"]')).toBeVisible();

  auth.stage("outage");
  const path = `/api/users/${user}/analytics/breakdown`;
  auth.allow(path, 503);
  const matches = (url: URL) => url.pathname === path;
  await page.route(matches, route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  await open(page);
  await expect(main(page).getByRole("alert")).toContainText("couldn’t load your portfolio");
  await page.unroute(matches);
  const retried = answers(page, ...ANALYTICS);
  await button(page, "Try again").click();
  await retried;
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$4.50");
});

test("portfolio-16 a trade and a delete are shown at once, also after Back", async ({ page, auth, baseURL }) => {
  const { price, record } = await setup(page, auth, baseURL!);
  await price("Testmon 04");
  await record("Testmon 04", "BUY", 1, "1.00", { printing: "reverse-holofoil" });
  await open(page);
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$4.50");

  auth.stage("assertions");
  let loaded = answers(page, /\/portfolio\/history$/);
  await goTo(page, "History");
  await loaded;
  await record("Testmon 04", "BUY", 2, "1.00", { printing: "reverse-holofoil" });
  loaded = answers(page, ...ANALYTICS);
  await page.goBack();
  await loaded;
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$13.50");

  loaded = answers(page, /\/portfolio\/history$/);
  await goTo(page, "History");
  await loaded;
  await main(page).getByRole("button", { name: /^Delete ?: Buy 2 ×/ }).click();
  loaded = answers(page, /\/portfolio\/history$/);
  await button(page, "Delete transaction").click();
  await loaded;
  loaded = answers(page, ...ANALYTICS);
  await goTo(page, "Analytics");
  await loaded;
  await expect(fact(page, "Summary", "Portfolio value")).toHaveText("$4.50");
});

test("portfolio-17 signed-out, ended and other users' sessions show no analytics", async ({ page, auth, baseURL, playwright }) => {
  const { credentials, user, price, record } = await setup(page, auth, baseURL!);
  await price("Testmon 01");
  await record("Testmon 01", "BUY", 1, "1234.00", { printing: "reverse-holofoil" });
  auth.stage("redirects");
  const anonymous = await playwright.request.newContext({ baseURL });
  for (const headers of [{}, { RSC: "1" }] as Record<string, string>[]) {
    const body = await (await anonymous.get("/dashboard/analytics", { headers, maxRedirects: 0 })).text();
    expect([body.includes("1234"), body.includes("1,234"), body.includes(credentials.email), body.includes("Testmon")]).toEqual([false, false, false, false]);
  }
  for (const path of ["performance?range=all&tz=UTC", "breakdown"]) {
    expect((await anonymous.get(`/api/users/${user}/analytics/${path}`)).status()).toBe(401);
  }
  const second = await auth.newContext();
  const other = await auth.seed(second);
  expect((await second.request.post("/api/auth/login", { data: other, headers: { Origin: baseURL! } })).status()).toBe(200);
  for (const path of ["performance?range=all&tz=UTC", "breakdown"]) {
    const refused = await second.request.get(`/api/users/${user}/analytics/${path}`);
    expect([refused.status(), (await refused.text()).includes("1234")]).toEqual([403, false]);
  }
  await anonymous.dispose();

  await open(page);
  await expect(fact(page, "Summary", "Total cost")).toHaveText("$1,234.00");
  const loaded = answers(page, /\/portfolio\/history$/);
  await goTo(page, "History");
  await loaded;
  let asked = 0;
  page.on("request", request => { if (request.url().includes("/analytics/")) asked++; });
  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/me", 401);
  auth.stage("history-back");
  await page.goBack();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fanalytics/);
  for (const move of [() => page.goForward(), () => page.goBack()]) {
    await move();
    await expect(page.getByText("$1,234.00").filter({ visible: true })).toHaveCount(0);
    await expect(page.getByText(credentials.email).filter({ visible: true })).toHaveCount(0);
  }
  expect(asked).toBe(0);
});

test.describe("narrow touch screen", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test("portfolio-18 charts work by keyboard and touch and fit 360px", async ({ page, auth, baseURL }) => {
    const { price, record } = await setup(page, auth, baseURL!);
    await price("Testmon 01");
    const earlier = await localDay(page, 40);
    await record("Testmon 01", "BUY", 1, "123456.00", { printing: "reverse-holofoil", traded_on: earlier.sent });
    await open(page);

    auth.stage("assertions");
    const surface = chart(page, "Value against cost").getByRole("application");
    const tip = chart(page, "Value against cost").locator(".recharts-tooltip-wrapper").getByRole("status");
    await surface.focus();
    await expect(tip).toContainText(earlier.shown);
    await expect(tip).toContainText("Value: Unavailable");
    await page.keyboard.press("ArrowRight");
    await expect(tip).toContainText((await localDay(page, 39)).shown);
    await surface.blur();
    await surface.scrollIntoViewIfNeeded();
    const box = (await surface.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width - 33, box.y + box.height / 2); // The plot ends 32px inside the chart.
    await expect(tip).toContainText((await localDay(page)).shown);
    await expect(tip).toContainText("Value: $4.50");
    expect(await fits(page)).toBe(true);

    for (const name of ["Show as table: Value against cost", "Show as table: Profit", "Show as table: Allocation by set"]) {
      await button(page, name).focus();
      await page.keyboard.press("Enter");
    }
    await expect(main(page).getByRole("table")).toHaveCount(3);
    await expect(main(page).getByRole("table", { name: "Allocation by set" })).toContainText("100.0%");
    expect(await fits(page)).toBe(true);
    for (const name of ["1 month", "Card"]) {
      await button(page, name).focus();
      const done = name === "1 month" ? answers(page, ANALYTICS[0]) : undefined;
      await page.keyboard.press("Space");
      await done;
      await expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
    }
  });
});

test("portfolio-19 only the analytics page downloads the chart library", async ({ page, auth, baseURL }) => {
  const { price, record } = await setup(page, auth, baseURL!);
  await price("Testmon 01");
  await record("Testmon 01", "BUY", 1, "1.00", { printing: "reverse-holofoil" });
  const scripts: Promise<boolean>[] = [];
  page.on("response", response => {
    if (response.request().resourceType() === "script") {
      scripts.push(response.text().then(body => body.includes("recharts-wrapper"), () => false));
    }
  });
  const charted = async () => (await Promise.all(scripts)).some(Boolean);
  for (const [path, request] of [["/dashboard", /\/portfolio$/], ["/dashboard/transactions", /\/portfolio\/history$/]] as const) {
    const loaded = answers(page, request);
    await page.goto(path);
    await loaded;
    await page.waitForLoadState("networkidle");
  }
  expect(scripts.length).toBeGreaterThan(0);
  expect(await charted()).toBe(false);
  await open(page);
  await expect(chart(page, "Value against cost").getByRole("application")).toBeVisible();
  await expect.poll(charted).toBe(true);
});

test.describe("touch screen during a session check", () => {
  test.use({ hasTouch: true });

  test("portfolio-20 an open chart tooltip is hidden while the session is rechecked", async ({ page, auth, baseURL }) => {
    const { price, record } = await setup(page, auth, baseURL!);
    await price("Testmon 01");
    await record("Testmon 01", "BUY", 1, "2.00", { printing: "reverse-holofoil" });
    await open(page);

    auth.stage("assertions");
    const surface = chart(page, "Value against cost").getByRole("application");
    await surface.scrollIntoViewIfNeeded();
    const box = (await surface.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    const tip = page.locator("main .recharts-tooltip-wrapper").first();
    await expect(tip).toBeVisible();

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/auth/me", async route => { await held; await route.continue(); });
    const asked = page.waitForRequest("**/api/auth/me");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await asked;
    await expect(page.getByRole("heading", { name: "Sales by realized profit" })).toBeHidden();
    try {
      await expect(tip).toBeHidden({ timeout: 2_000 });
    } finally {
      release();
    }
    await expect(page.getByRole("heading", { name: "Sales by realized profit" })).toBeVisible();
    await expect(tip).toBeHidden();
    await surface.scrollIntoViewIfNeeded();
    const again = (await surface.boundingBox())!;
    await page.touchscreen.tap(again.x + again.width / 2, again.y + again.height / 2);
    await expect(tip).toBeVisible();
  });
});

/** Parts of the chart tooltips, and of a planted element, that would be painted. */
const painted = () => [...document.querySelectorAll("main .recharts-tooltip-wrapper, main .recharts-tooltip-wrapper *, [data-probe]")]
  .filter(node => getComputedStyle(node).visibility !== "hidden" && node.getClientRects().length > 0 && node.textContent).length;

/** A signed-in analytics page with one priced holding, and its first chart. */
async function charted(page: Page, auth: Auth, baseURL: string) {
  const account = await setup(page, auth, baseURL);
  await account.price("Testmon 01");
  // Several days, so that the arrow keys have somewhere to go.
  const earlier = await localDay(page, 10);
  await account.record("Testmon 01", "BUY", 1, "2.00", { printing: "reverse-holofoil", traded_on: earlier.sent });
  await open(page);
  const surface = chart(page, "Value against cost").getByRole("application");
  await expect(surface).toBeVisible();
  const tip = chart(page, "Value against cost").locator(".recharts-tooltip-wrapper");
  const hover = async () => {
    await surface.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    const box = (await surface.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(tip).toBeVisible();
  };
  return { ...account, surface, tip, hover };
}

/** Holds the session check until released. */
async function holdSessionCheck(page: Page) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/auth/me", async route => { await held; await route.continue(); });
  return async () => { release(); await page.unrouteAll({ behavior: "wait" }); };
}

const sales = (page: Page) => page.getByRole("heading", { name: "Sales by realized profit" });

test("portfolio-21 mouse and keyboard tooltips close for a session check and stay closed", async ({ page, auth, baseURL }) => {
  const { surface, tip, hover } = await charted(page, auth, baseURL!);
  auth.stage("assertions");
  const open = {
    mouse: hover,
    keyboard: async () => {
      await page.mouse.move(0, 0);
      await surface.focus();
      await page.keyboard.press("ArrowRight");
      await expect(tip).toBeVisible();
    },
  };
  for (const [name, show] of Object.entries(open)) {
    await show();
    const release = await holdSessionCheck(page);
    const asked = page.waitForRequest("**/api/auth/me");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await asked;
    await expect(sales(page)).toBeHidden();
    expect({ name, painted: await page.evaluate(painted) }).toEqual({ name, painted: 0 });
    await release();
    await expect(sales(page)).toBeVisible();
    await expect(tip).toBeHidden();
    await show();
    await surface.blur();
  }
});

test("portfolio-22 nothing on a covered page is painted: hidden tab, leaving, Back, outage and revocation", async ({ page, auth, baseURL }) => {
  const { credentials, surface, tip, hover } = await charted(page, auth, baseURL!);
  auth.stage("assertions");
  // Text that asks to be seen, as a later library might.
  await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.setAttribute("data-probe", "");
    probe.style.visibility = "visible";
    probe.textContent = "private";
    document.querySelector("main figure")!.append(probe);
  });
  // Read in the same task as the event, so before anything can be painted.
  for (const event of ["hidden", "pagehide"] as const) {
    await hover();
    const release = await holdSessionCheck(page);
    expect(await page.evaluate(painted)).toBeGreaterThan(0);
    const after = await page.evaluate(([kind, count]) => {
      if (kind === "hidden") {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      } else window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      return (0, eval)(`(${count})`)() as number;
    }, [event, painted.toString()] as const);
    expect({ event, painted: after }).toEqual({ event, painted: 0 });
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await release();
    await expect(sales(page)).toBeVisible();
    await expect(tip).toBeHidden();
  }

  await hover();
  let loaded = answers(page, /\/portfolio\/history$/);
  await goTo(page, "History");
  await loaded;
  // The span Recharts measures labels in is outside the page: emptied and never painted.
  expect(await page.evaluate(() => {
    const span = document.getElementById("recharts_measurement_span");
    return span ? [span.textContent, getComputedStyle(span).visibility] : ["", "hidden"];
  })).toEqual(["", "hidden"]);
  loaded = answers(page, ...ANALYTICS);
  await page.goBack();
  await loaded;
  await expect(sales(page)).toBeVisible();
  await expect(page.locator("main:visible .recharts-tooltip-wrapper").first()).toBeHidden();

  auth.stage("outage");
  await hover();
  auth.allow("/api/auth/me", 503);
  await auth.flags({ sessionUnavailable: true });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("Your session is unverified.").filter({ visible: true })).toBeVisible();
  expect(await page.evaluate(painted)).toBe(0);
  await auth.flags({ sessionUnavailable: false });
  const restored = answers(page, ...ANALYTICS);
  await page.reload();
  await restored;

  auth.stage("revoked");
  await surface.scrollIntoViewIfNeeded();
  await hover();
  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/me", 401);
  const held = await holdSessionCheck(page);
  const asked = page.waitForRequest("**/api/auth/me");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await asked;
  await expect(sales(page)).toBeHidden();
  expect(await page.evaluate(painted)).toBe(0);
  await held();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fanalytics/);
  expect(await page.evaluate(painted)).toBe(0);
});
