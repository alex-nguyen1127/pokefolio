import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, latch } from "./auth-fixtures";

// Card data is synthetic (scripts/e2e_cards.py). Images are answered here and
// every other external request is aborted and fails the test.
const IMAGE_HOST = "images.example.test";
const PIXEL = '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#6ee7b7"/></svg>';
let blocked: string[] = [];

async function isolate(context: BrowserContext, baseURL: string) {
  await context.route(url => url.origin !== new URL(baseURL).origin, async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== IMAGE_HOST) {
      blocked.push(url.hostname);
      await route.abort();
    } else if (url.pathname === "/broken.png") {
      await route.fulfill({ status: 404, body: "" });
    } else {
      await route.fulfill({ status: 200, contentType: "image/svg+xml", body: PIXEL });
    }
  });
}

test.beforeEach(async ({ context, baseURL }) => { blocked = []; await isolate(context, baseURL!); });
test.afterEach(() => { expect(blocked).toEqual([]); });

type Credentials = { email: string; password: string };
const main = (page: Page) => page.locator("main:visible");
const results = (page: Page) => main(page).getByRole("region", { name: "Search results" });
const status = (page: Page) => main(page).getByTestId("search-status");
const nameBox = (page: Page) => main(page).getByLabel("Card name", { exact: true });
const select = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const searchButton = (page: Page) => main(page).getByRole("button", { name: "Search", exact: true });
const cardLink = (page: Page, name: string) => results(page).getByRole("link", { name });

async function signIn(page: Page, credentials: Credentials) {
  const form = page.locator("form:visible");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** The combined list is shown, or there is no search: a session is not ended with a sealed request open. */
const sealedShown = (page: Page) =>
  expect(main(page).getByRole("region", { name: "Search results" }).getByRole("listitem").first()
    // Without a search nothing is listed or asked of either source.
    .or(main(page).getByTestId("search-status").filter({ hasText: /^Enter at least/ }))).toBeVisible();
const address = (page: Page) => { const url = new URL(page.url()); return `${url.pathname}${url.search}`; };

test("cards-01 signed-out search and card pages return after login, then Browse cards works", async ({ page, auth }) => {
  const credentials = await auth.seed();
  auth.stage("redirects");
  const search = "/dashboard/cards?q=testmon+0&type=Water";
  await page.goto(search);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: search })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL(search);
  await expect(status(page)).toHaveText("Page 1 of 1 · 9 cards");
  await expect(nameBox(page)).toHaveValue("testmon 0");

  await cardLink(page, "Testmon 03").click();
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 03" })).toBeVisible();
  const card = address(page);
  expect(card.endsWith("?q=testmon+0&type=Water")).toBe(true);
  await page.context().clearCookies();
  await page.goto(card);
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: card })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL(card);
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 03" })).toBeVisible();

  auth.stage("assertions");
  const navigation = page.getByRole("navigation", { name: "Account" });
  await navigation.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toBeVisible();
  await navigation.getByRole("link", { name: "Browse cards", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards");
  await expect(status(page)).toHaveText("Enter at least 2 characters or choose a filter to search.");
  await expect(navigation.getByRole("link", { name: "Browse cards", exact: true })).toHaveAttribute("aria-current", "page");
});

test("cards-02 search, filters, set selection and pages survive reload, Back and Forward", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.allow("/broken.png", 404); // One card in the old set has a failing image.
  let searches = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/cards") searches++; });
  await page.goto("/dashboard/cards");
  await expect(select(page, "Rarity").locator("option")).toHaveCount(2);
  auth.stage("assertions");
  await nameBox(page).fill("testmon");
  expect(searches).toBe(0);
  await nameBox(page).press("Enter");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  await expect(results(page).getByRole("listitem")).toHaveCount(24);

  await results(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&page=2");
  await expect(status(page)).toHaveText("Page 2 of 2 · 30 cards");
  await expect(results(page).getByRole("listitem")).toHaveCount(6);
  await expect(results(page).getByRole("heading", { name: "Results" })).toBeFocused();
  await page.reload();
  await expect(status(page)).toHaveText("Page 2 of 2 · 30 cards");
  await expect(nameBox(page)).toHaveValue("testmon");

  auth.stage("history");
  await select(page, "Pokémon type").selectOption("Water");
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&type=Water");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  await page.goBack();
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&page=2");
  await expect(status(page)).toHaveText("Page 2 of 2 · 30 cards");
  await expect(select(page, "Pokémon type")).toHaveValue("");
  await page.goForward();
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&type=Water");
  await expect(select(page, "Pokémon type")).toHaveValue("Water");

  await main(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards");
  await expect(nameBox(page)).toHaveValue("");
  await main(page).getByLabel("Find a set", { exact: true }).fill("old");
  await expect(select(page, "Set").locator("optgroup")).toHaveCount(1);
  await select(page, "Set").selectOption({ label: "Synthetic Old Set" });
  await expect(status(page)).toHaveText("Page 1 of 1 · 4 cards");
  const chosen = await select(page, "Set").inputValue();
  await page.reload();
  await expect(status(page)).toHaveText("Page 1 of 1 · 4 cards");
  await expect(select(page, "Set")).toHaveValue(chosen);

  await page.goto("/dashboard/cards?q=testmon&page=9");
  await expect(status(page)).toHaveText("There are no results on page 9.");
  await results(page).getByRole("button", { name: "Go to page 1", exact: true }).click();
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
});

test("cards-03 card details show prices, source and notes, and the way back restores the search", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  await page.goto("/dashboard/cards?q=testmon&page=2");
  await cardLink(page, "Testmon 27").click();
  auth.stage("assertions");
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 27" })).toBeVisible();
  for (const text of ["Synthetic New Set", "Sparkly Rare", "Synthetic Artist", "$4.50", "$1.25", "Unavailable",
    "Prices may not cover 1st Edition or other special printings.", "Updated by Synthetic Cards: Dec 20, 2026",
    "Card data from Synthetic Cards.", "not affiliated with"]) {
    await expect(main(page)).toContainText(text);
  }
  await expect(main(page)).not.toContainText("$0");
  await expect(main(page).getByRole("img", { name: "Card image: Testmon 27" })).toBeVisible();
  await page.reload();
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 27" })).toBeVisible();

  auth.stage("history");
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&page=2");
  await expect(status(page)).toHaveText("Page 2 of 2 · 30 cards");
  await cardLink(page, "Testmon 28").click();
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 28" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&page=2");
  await expect(status(page)).toHaveText("Page 2 of 2 · 30 cards");
  await expect(nameBox(page)).toHaveValue("testmon");
});

test("cards-04 missing and unexpected images, missing prices and unknown cards", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.allow("/broken.png", 404);
  await page.goto("/dashboard/cards?q=oddmon");
  await expect(status(page)).toHaveText("Page 1 of 1 · 4 cards");
  // No image, a failed image and an image on another host all show the placeholder.
  for (const name of ["Oddmon Noimage", "Oddmon Broken", "Oddmon Elsewhere"]) {
    await cardLink(page, name).scrollIntoViewIfNeeded();
    await expect(cardLink(page, name)).toContainText("Image unavailable");
  }
  await cardLink(page, "Oddmon Unpriced").click();
  auth.stage("assertions");
  await expect(main(page)).toContainText("Price unavailable.");
  await expect(main(page)).not.toContainText("$");

  const unknown = randomUUID().replaceAll("-", "");
  auth.allow(`/api/cards/${unknown}`, 404);
  await page.goto(`/dashboard/cards/${unknown}?q=oddmon`);
  await expect(main(page).getByRole("heading", { name: "Card not found", exact: true })).toBeVisible();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await expect(page).toHaveURL("/dashboard/cards?q=oddmon");
  await page.goto("/dashboard/cards/sets");
  await expect(main(page).getByRole("heading", { name: "Card not found", exact: true })).toBeVisible();
});

test("cards-05 outages, stale results, failed filter lists and out-of-order responses", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("outage");
  auth.allow("/api/cards", 503); auth.allow("/api/cards/sets", 503);
  let down = true;
  const unavailable = { status: 503, json: { detail: "Card data is unavailable" } };
  await page.route(url => url.pathname === "/api/cards/sets", route => down ? route.fulfill(unavailable) : route.continue());
  await page.route(url => url.pathname === "/api/cards", route => down ? route.fulfill(unavailable) : route.continue());
  await page.goto("/dashboard/cards?q=testmon");
  await expect(results(page).getByRole("alert")).toContainText("Card data is temporarily unavailable.");
  await expect(main(page)).toContainText("We couldn’t load sets. You can still search.");
  down = false;
  await results(page).getByRole("button", { name: "Try again", exact: true }).click();
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  await main(page).getByRole("button", { name: "Retry sets", exact: true }).click();
  await expect(select(page, "Set").locator("optgroup")).toHaveCount(2);

  auth.stage("recovery");
  const held = latch(); const answered = latch();
  await page.route(url => url.pathname === "/api/cards" && url.searchParams.get("q") === "oddmon", async route => {
    await held.promise;
    // The page has already abandoned this request, so delivery may fail.
    await route.continue().catch(() => {});
    answered.release();
  });
  await nameBox(page).fill("oddmon"); await searchButton(page).click();
  await expect(status(page)).toHaveText("Searching cards…");
  await nameBox(page).fill("testmon 1"); await searchButton(page).click();
  await expect(status(page)).toHaveText("Page 1 of 1 · 10 cards");
  held.release(); await answered.promise;
  await expect(status(page)).toHaveText("Page 1 of 1 · 10 cards");
  await expect(results(page)).not.toContainText("Oddmon");

  await page.route(url => url.pathname === "/api/cards" && url.searchParams.get("q") === "partial", route => route.fulfill({
    json: { cards: [], page: 1, page_size: 24, total: null, has_more: false, stale: true, incomplete: true },
  }));
  await nameBox(page).fill("partial"); await searchButton(page).click();
  await expect(status(page)).toHaveText("No saved cards match your search.");
  await expect(results(page)).toContainText("These results may be out of date.");
  await expect(results(page)).toContainText("some matches may be missing");
});

test("cards-06 a session revoked while browsing returns to the same search after login", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  await page.goto("/dashboard/cards?q=testmon");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  await sealedShown(page);
  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/cards", 401); auth.allow("/api/auth/me", 401);
  auth.stage("redirects");
  await results(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(page).toHaveURL(`/login?${new URLSearchParams({ next: "/dashboard/cards?q=testmon&page=2" })}`);
  await signIn(page, credentials);
  await expect(page).toHaveURL("/dashboard/cards?q=testmon&page=2");
  await expect(status(page)).toHaveText("Page 2 of 2 · 30 cards");
});

test("cards-07 keyboard use and a phone-width screen", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/dashboard/cards");
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await nameBox(page).focus();
  await page.keyboard.type("testmon");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  auth.stage("assertions");
  await expect.poll(fits).toBe(true);
  await cardLink(page, "Testmon 01").focus();
  await page.keyboard.press("Enter");
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 01" })).toBeVisible();
  await expect.poll(fits).toBe(true);
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
});

test("cards-08 signing out on a card page hides card content, including after Back", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  await page.goto("/dashboard/cards?q=testmon");
  await sealedShown(page);
  await cardLink(page, "Testmon 03").click();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await cardLink(page, "Testmon 04").click();
  await expect(main(page).getByRole("heading", { level: 1, name: "Testmon 04" })).toBeVisible();

  auth.stage("history");
  await page.getByRole("button", { name: "Sign out", exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL("/login");
  const privateContent = async () => {
    const text = await page.locator("body").innerText();
    return text.includes("Testmon") || text.includes(credentials.email);
  };
  for (let step = 0; step < 3; step++) {
    await page.goBack();
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcards/);
    await expect(page.locator("form:visible")).toBeVisible();
    expect(await privateContent()).toBe(false);
  }
});

test("cards-09 signed-out HTML and RSC requests for card pages get a login redirect and no page content", async ({ page, auth }) => {
  const credentials = await auth.seed();
  const request = page.context().request;
  auth.stage("redirects");
  for (const path of ["/dashboard/cards?q=testmon&type=Water", "/dashboard/cards/proxy-test-card?q=testmon"]) {
    for (const headers of [{}, { RSC: "1" }] as Record<string, string>[]) {
      const body = await (await request.get(path, { headers })).text();
      expect(body.includes(`/login?${new URLSearchParams({ next: path })}`)).toBe(true);
      for (const hidden of ["Signed in as", "CARD CATALOGUE", "Card name", "initialState", "Proxy test", credentials.email]) {
        expect(body.includes(hidden)).toBe(false);
      }
    }
  }
});

const refocus = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
const scrollTop = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Delays the session check until released, so the hidden state can be inspected. */
async function holdSessionCheck(page: Page) {
  const gate = latch();
  const url = (address: URL) => address.pathname === "/api/auth/me";
  await page.route(url, async route => { await gate.promise; await route.continue(); });
  return async () => {
    const answered = page.waitForResponse(response => url(new URL(response.url())));
    gate.release();
    await answered;
  };
}

test("cards-10 returning to the tab keeps the page without showing it early, and a revoked session removes it", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  let requests: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/cards")) requests.push(url.pathname);
    // A server refresh of the page, which would rebuild it.
    else if (url.pathname.startsWith("/dashboard") && request.headers().rsc) requests.push("refresh");
  });
  const account = page.getByRole("navigation", { name: "Account" });
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 600 });
    await page.goto("/dashboard/cards?q=testmon");
    await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
    await sealedShown(page);
    await expect(select(page, "Set").locator("optgroup")).toHaveCount(2);
    await nameBox(page).fill("unsent text");
    await main(page).getByLabel("Find a set", { exact: true }).fill("old");
    await nameBox(page).focus();
    for (const position of [700, 100_000]) {
      await page.evaluate(top => { window.scrollTo(0, top); }, position);
      const before = await scrollTop(page);
      expect(before).toBeGreaterThan(400);
      requests = [];
      const release = await holdSessionCheck(page);
      await refocus(page);
      auth.stage("assertions");
      await expect(page.getByRole("status").filter({ hasText: "Loading cards…" })).toBeVisible();
      await expect(nameBox(page)).toBeHidden();
      await expect(page.getByText("Testmon 01", { exact: true })).toBeHidden();
      // Absent from the accessibility tree, not only painted over.
      await expect(page.getByRole("link", { name: /Testmon/ })).toHaveCount(0);
      await expect(page.getByRole("searchbox")).toHaveCount(0);
      await expect(account).not.toContainText(credentials.email);
      await release();
      await expect(nameBox(page)).toBeVisible();
      await expect(account).toContainText(credentials.email);
      await expect(nameBox(page)).toHaveValue("unsent text");
      await expect(main(page).getByLabel("Find a set", { exact: true })).toHaveValue("old");
      await expect(nameBox(page)).toBeFocused();
      await expect.poll(() => scrollTop(page)).toBe(before);
      expect(requests).toEqual([]);
    }
  }

  await page.goto("/dashboard/cards?q=testmon");
  await sealedShown(page);
  await cardLink(page, "Testmon 03").click();
  const heading = main(page).getByRole("heading", { level: 1, name: "Testmon 03" });
  await expect(heading).toBeVisible();
  requests = [];
  let release = await holdSessionCheck(page);
  await refocus(page);
  await expect(page.getByRole("heading", { name: "Testmon 03" })).toHaveCount(0);
  await release();
  await expect(heading).toBeVisible();
  expect(requests).toEqual([]);

  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/me", 401);
  auth.stage("redirects");
  release = await holdSessionCheck(page);
  await refocus(page);
  await expect(page.getByRole("heading", { name: "Testmon 03" })).toHaveCount(0);
  await release();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcards/);
  auth.stage("history");
  await page.goBack();
  await expect(page).toHaveURL(/\/login/);
  const text = await page.locator("body").innerText();
  expect(text.includes("Testmon") || text.includes(credentials.email)).toBe(false);
});

test("cards-11 a sign-out in another tab during a session check never shows the page again", async ({ page, context, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  await page.goto("/dashboard/cards?q=testmon");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  await sealedShown(page);
  const other = await context.newPage();
  await other.goto("/dashboard");
  await expect(other.locator('[data-session-ready="true"]:visible')).toHaveCount(1);

  // The first answer is taken while still signed in, and delivered after the sign-out.
  const fetched = latch(); const gate = latch(); let checks = 0;
  const url = (address: URL) => address.pathname === "/api/auth/me";
  await page.route(url, async route => {
    if (++checks > 1) { await route.continue(); return; }
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    fetched.release();
    await gate.promise;
    await route.fulfill({ response });
  });
  auth.allow("/api/auth/me", 401);
  auth.stage("cross-tab");
  await refocus(page);
  await fetched.promise;
  await expect(nameBox(page)).toBeHidden();
  // Records every change that leaves the card link or the email on screen.
  await page.evaluate(email => {
    const shown = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && !element.closest("[inert]");
    const seen = () => [...document.querySelectorAll("a, span")].some(element =>
      (element.textContent?.startsWith("Testmon") || element.textContent === email) && shown(element));
    new MutationObserver(() => { if (seen()) document.documentElement.dataset.exposed = "true"; })
      .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  }, credentials.email);
  await other.getByRole("button", { name: "Sign out", exact: true }).filter({ visible: true }).click();
  await expect(other).toHaveURL("/login");
  gate.release();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcards/);
  expect(checks).toBeGreaterThan(1);
  expect(await page.locator("html").getAttribute("data-exposed")).toBeNull();
});

// Kept pages. Next keeps visited pages in the DOM, hidden, and can show them again.
const account = (page: Page) => page.getByRole("navigation", { name: "Account" });
const brand = (page: Page) => page.getByRole("link", { name: "PokéFolio home", exact: true }).filter({ visible: true });
const welcome = (page: Page) => page.getByRole("heading", { name: "Welcome to your dashboard", exact: true });
const cardHeading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const signOutButton = (page: Page) => page.getByRole("button", { name: "Sign out", exact: true }).filter({ visible: true });
const DASHBOARD = "Welcome to your dashboard";

/**
 * Records whether ``marker`` text, or the account email beside it, is ever visible.
 * Checked on every DOM change and every animation frame, not only once settled.
 * A MutationObserver runs after each React commit and before the next paint.
 */
async function watchFor(page: Page, marker: string, email: string) {
  await page.evaluate(([text, address]) => {
    const state = window as unknown as { exposed: string[]; stopWatching?: () => void };
    state.stopWatching?.();
    state.exposed = [];
    const shown = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && !element.closest("[inert]");
    const look = () => {
      for (const element of document.querySelectorAll("h1, a span, a h3, ul a")) {
        if (!element.textContent?.startsWith(text) || !shown(element)) continue;
        state.exposed.push("content");
        const owner = element.closest("main")?.parentElement;
        for (const node of owner?.querySelectorAll("header span") ?? []) {
          if (node.textContent === address && shown(node)) state.exposed.push("email");
        }
      }
    };
    const observer = new MutationObserver(look);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    let running = true;
    const frame = () => { if (running) { look(); requestAnimationFrame(frame); } };
    requestAnimationFrame(frame);
    state.stopWatching = () => { running = false; observer.disconnect(); };
  }, [marker, email]);
}
const exposures = (page: Page) => page.evaluate(() => [...new Set((window as unknown as { exposed: string[] }).exposed)]);

async function returnToTab(page: Page) {
  const answered = page.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/me");
  await refocus(page);
  await answered;
}

/**
 * Resolves once each of these API requests has been answered. Call it before the
 * action that sends them, so that a session is not ended while one is in flight.
 */
const answers = (page: Page, ...paths: RegExp[]) => Promise.all(paths.map(path =>
  page.waitForResponse(response => path.test(new URL(response.url()).pathname))));
const PORTFOLIO = /^\/api\/users\/[^/]+\/portfolio$/;
const CARD_LISTS = [/^\/api\/cards\/sets$/, /^\/api\/cards\/filters$/];

/** Leaves each page only once its requests are answered. */
async function openDashboardThenCards(page: Page) {
  const portfolio = answers(page, PORTFOLIO);
  await page.goto("/dashboard");
  await expect(welcome(page)).toBeVisible();
  await portfolio;
  const lists = answers(page, ...CARD_LISTS);
  await account(page).getByRole("link", { name: "Browse cards", exact: true }).click();
  await expect(nameBox(page)).toBeVisible();
  await lists;
  await sealedShown(page);
}

/** A kept card page asks for its data again when shown; FastAPI refuses an ended session. */
function allowRefused(auth: { allow(path: string, status: number): void }) {
  for (const path of ["/api/auth/me", "/api/cards", "/api/cards/sets", "/api/cards/filters"]) auth.allow(path, 401);
}

async function openCard(page: Page, name: string, auth?: { allow(path: string, status: number): void },
  { listsAnswered = false } = {}) {
  const lists = listsAnswered ? answers(page, ...CARD_LISTS) : undefined;
  await page.goto("/dashboard/cards?q=testmon");
  await lists;
  await sealedShown(page);
  await cardLink(page, name).click();
  await expect(cardHeading(page, name)).toBeVisible();
  auth?.allow(`/api/cards/${new URL(page.url()).pathname.split("/").at(-1)}`, 401);
}

test("cards-12 Back to a kept page after revocation or during an outage never shows it", async ({ page, auth }) => {
  const credentials = await auth.seed();
  const session = (address: URL) => address.pathname === "/api/auth/me";
  const signBackIn = async () => { await page.context().clearCookies(); await auth.login(page, credentials); };
  allowRefused(auth); auth.allow("/api/auth/me", 503);
  await auth.login(page, credentials);

  for (const [returned, failure] of [[true, "revoke"], [false, "revoke"], [true, "outage"], [false, "outage"]] as const) {
    for (const destination of ["dashboard", "card"] as const) {
      auth.stage("login");
      if (destination === "dashboard") await openDashboardThenCards(page);
      else {
        await openCard(page, "Testmon 03", auth, { listsAnswered: true });
        const portfolio = answers(page, PORTFOLIO);
        await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
        await expect(welcome(page)).toBeVisible();
        await portfolio;
      }
      if (returned) {
        // On the dashboard, the portfolio is asked for again after the session check.
        const again = destination === "card" ? answers(page, PORTFOLIO) : undefined;
        await returnToTab(page);
        await again;
      }
      auth.stage("history");
      if (failure === "revoke") auth.invalidate(credentials.email, "revoke");
      else await page.route(session, route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
      await watchFor(page, destination === "dashboard" ? DASHBOARD : "Testmon 03", credentials.email);
      await page.goBack();
      if (failure === "revoke") await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
      else await expect(page.getByRole("status").filter({ hasText: "Your session is unverified." })).toBeVisible();
      expect(await exposures(page)).toEqual([]);
      if (failure === "revoke") await signBackIn();
      else await page.unroute(session);
    }
  }

  // Reached again by a link instead of Back.
  await openDashboardThenCards(page);
  auth.invalidate(credentials.email, "revoke");
  await watchFor(page, DASHBOARD, credentials.email);
  await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
  expect(await exposures(page)).toEqual([]);
  // A sixth sign-in: move the test limiter's clock on rather than raise its quota.
  await auth.flags({ clockOffset: 61 });
  await signBackIn();

  // From a card page back to the search results.
  await openCard(page, "Testmon 03", auth, { listsAnswered: true });
  auth.invalidate(credentials.email, "revoke");
  await watchFor(page, "Testmon 01", credentials.email);
  await page.goBack();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcards/);
  expect(await exposures(page)).toEqual([]);
});

test("cards-13 Back from the home page after signing out elsewhere never shows a protected page", async ({ page, context, auth }) => {
  const credentials = await auth.seed();
  allowRefused(auth);
  for (const destination of ["dashboard", "search", "card"] as const) {
    auth.stage("login");
    await page.context().clearCookies();
    await auth.login(page, credentials);
    if (destination === "search") {
      await page.goto("/dashboard/cards?q=testmon");
      await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
      await sealedShown(page);
    } else if (destination === "card") await openCard(page, "Testmon 03", auth);
    await brand(page).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { level: 1, name: "A little more perspective on every card." })).toBeVisible();

    auth.stage("cross-tab");
    const other = await context.newPage();
    await other.goto("/dashboard");
    await signOutButton(other).click();
    await expect(other).toHaveURL("/login");
    await other.close();

    auth.stage("history");
    await watchFor(page, { dashboard: DASHBOARD, search: "Testmon 01", card: "Testmon 03" }[destination], credentials.email);
    await page.goBack();
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
    expect(await exposures(page)).toEqual([]);
  }
});

test("cards-14 a page shown again by any route is hidden until checked, then kept for the same user", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("history");
  await page.goto("/dashboard/cards?q=testmon");
  await expect(status(page)).toHaveText("Page 1 of 2 · 30 cards");
  await sealedShown(page);
  await main(page).getByLabel("Find a set", { exact: true }).fill("old");
  await account(page).getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(welcome(page)).toBeVisible();

  // Back to the kept search: nothing shows while the check is held.
  auth.stage("assertions");
  let release = await holdSessionCheck(page);
  await watchFor(page, "Testmon 01", credentials.email);
  await page.goBack();
  await expect(page).toHaveURL("/dashboard/cards?q=testmon");
  await expect(page.getByRole("status").filter({ hasText: "Loading cards…" })).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  expect(await exposures(page)).toEqual([]);
  await release();
  // The same page, not a rebuilt one. (The name box follows the address on navigation.)
  await expect(nameBox(page)).toHaveValue("testmon");
  await expect(main(page).getByLabel("Find a set", { exact: true })).toHaveValue("old");

  // Forward to the kept dashboard, then out to the home page and back.
  auth.stage("navigation");
  release = await holdSessionCheck(page);
  await watchFor(page, DASHBOARD, credentials.email);
  await page.goForward();
  await expect(page).toHaveURL("/dashboard");
  await expect(page.getByRole("status").filter({ hasText: "Loading your dashboard…" })).toBeVisible();
  expect(await exposures(page)).toEqual([]);
  await release();
  await expect(welcome(page)).toBeVisible();
  await brand(page).click();
  await expect(page).toHaveURL("/");
  release = await holdSessionCheck(page);
  await watchFor(page, DASHBOARD, credentials.email);
  await page.goBack();
  await expect(page.getByRole("status").filter({ hasText: "Loading your dashboard…" })).toBeVisible();
  expect(await exposures(page)).toEqual([]);
  await release();
  await expect(welcome(page)).toBeVisible();

  // Tab in the background, and a document put away and restored (events dispatched).
  auth.stage("cross-tab");
  for (const [leave, come] of [
    ["visibility-hidden", "visibility-visible"], ["pagehide", "pageshow"],
  ]) {
    const dispatch = (name: string) => page.evaluate(event => {
      if (event.startsWith("visibility-")) {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: event.slice("visibility-".length) });
        document.dispatchEvent(new Event("visibilitychange"));
      } else window.dispatchEvent(new PageTransitionEvent(event, { persisted: true }));
    }, name);
    release = await holdSessionCheck(page);
    await dispatch(leave);
    await expect(welcome(page)).toHaveCount(0);
    await expect(account(page)).not.toContainText(credentials.email);
    await dispatch(come);
    await expect(welcome(page)).toHaveCount(0);
    await release();
    await expect(welcome(page)).toBeVisible();
  }

  // Enough other pages that the first is dropped and later rebuilt from Next's cache.
  auth.stage("recovery");
  await page.goto("/dashboard");
  await expect(welcome(page)).toBeVisible();
  await account(page).getByRole("link", { name: "Browse cards", exact: true }).click();
  await nameBox(page).fill("testmon"); await searchButton(page).click();
  await cardLink(page, "Testmon 01").click();
  await expect(cardHeading(page, "Testmon 01")).toBeVisible();
  await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
  await cardLink(page, "Testmon 02").click();
  await expect(cardHeading(page, "Testmon 02")).toBeVisible();
  await brand(page).click();
  await expect(page).toHaveURL("/");
  auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/me", 401); auth.allow("/api/cards", 401);
  auth.stage("redirects");
  await watchFor(page, DASHBOARD, credentials.email);
  // Six entries back: home, card, search, card, search, search, dashboard.
  await page.evaluate(() => { history.go(-6); });
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
  expect(await exposures(page)).toEqual([]);

  // Card pages are siblings, so visiting several drops the first and rebuilds it.
  await page.context().clearCookies();
  await auth.login(page, credentials);
  await page.goto("/dashboard/cards?q=testmon");
  for (const name of ["Testmon 01", "Testmon 02", "Testmon 03", "Testmon 04", "Testmon 05"]) {
    await sealedShown(page);
    await cardLink(page, name).click();
    await expect(cardHeading(page, name)).toBeVisible();
    await main(page).getByRole("link", { name: "Back to search results", exact: true }).click();
    await expect(cardLink(page, name)).toBeVisible();
  }
  const first = await cardLink(page, "Testmon 01").getAttribute("href");
  auth.invalidate(credentials.email, "revoke");
  auth.allow(`/api/cards/${first!.split("?")[0].split("/").at(-1)}`, 401);
  await watchFor(page, "Testmon 01", credentials.email);
  // The search results also name the card, so only its heading counts here.
  await page.evaluate(() => {
    const state = window as unknown as { heading: boolean };
    state.heading = false;
    new MutationObserver(() => {
      for (const element of document.querySelectorAll("h1")) {
        if (element.textContent === "Testmon 01" && !element.closest("[inert]") &&
            element.checkVisibility({ visibilityProperty: true })) state.heading = true;
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  // Back over four later card pages and their searches to the first card.
  await page.evaluate(() => { history.go(-9); });
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcards/);
  expect(await page.evaluate(() => (window as unknown as { heading: boolean }).heading)).toBe(false);
});

test("cards-15 sign-in, registration and sign-out work again when returned to in the same tab", async ({ page, auth }) => {
  const credentials = { email: `e2e-${randomUUID()}@example.com`, password: `Synthetic passphrase ${randomUUID()}` };
  const form = page.locator("form:visible");
  const submit = form.locator('button[type="submit"]');
  auth.stage("registration");
  await page.goto("/register");
  await form.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form.getByLabel("Password", { exact: true }).fill(credentials.password);
  await form.getByLabel("Confirm password", { exact: true }).fill(credentials.password);
  await submit.click();
  await expect(page).toHaveURL("/login?registered=1");
  await form.getByRole("link", { name: "Create an account", exact: true }).click();
  await expect(page).toHaveURL("/register");
  await expect(submit).toHaveText("Create account");
  await expect(submit).toBeEnabled();
  await expect(form.getByLabel("Email address", { exact: true })).toHaveValue("");

  auth.stage("login");
  await page.goto("/login");
  await signIn(page, credentials);
  await expect(welcome(page)).toBeVisible();
  auth.allow("/api/auth/me", 401);
  for (const ending of ["sign-out", "revoke", "sign-out"] as const) {
    auth.stage("logout");
    if (ending === "sign-out") await signOutButton(page).click();
    else {
      auth.invalidate(credentials.email, "revoke");
      await refocus(page);
    }
    await expect(page).toHaveURL(/\/login/);
    auth.stage("login");
    await expect(submit).toHaveText("Sign in");
    await expect(submit).toBeEnabled();
    await expect(form.getByLabel("Email address", { exact: true })).toBeEnabled();
    await signIn(page, credentials);
    await expect(welcome(page)).toBeVisible();
    await expect(signOutButton(page)).toBeEnabled();
  }
});

test("cards-16 sign-in and registration cannot submit before they are ready, and keep early typing", async ({ page, auth }) => {
  const credentials = await auth.seed();
  const scripts = (address: URL) => address.pathname.startsWith("/_next/static/") && address.pathname.endsWith(".js");
  for (const [path, label, fields] of [
    ["/register", "Create account", ["Email address", "Password", "Confirm password"]],
    ["/login", "Sign in", ["Email address", "Password"]],
  ] as const) {
    auth.stage("validation");
    const gate = latch(); let documents = 0;
    const count = (request: { resourceType(): string }) => { if (request.resourceType() === "document") documents++; };
    page.on("request", count);
    await page.route(scripts, async route => { await gate.promise; await route.continue(); });
    await page.goto(path, { waitUntil: "commit" });
    const form = page.locator("form:visible");
    const value = (field: string) => field === "Email address" ? credentials.email : credentials.password;
    for (const field of fields) await form.getByLabel(field, { exact: true }).fill(value(field));
    const submit = form.getByRole("button", { name: label, exact: true });
    await expect(submit).toBeDisabled();
    await form.getByLabel(fields.at(-1)!, { exact: true }).press("Enter");
    await submit.click({ force: true });
    gate.release();
    await expect(submit).toBeEnabled();
    for (const field of fields) expect(await form.getByLabel(field, { exact: true }).inputValue() === value(field)).toBe(true);
    expect(documents).toBe(1);
    page.off("request", count);
    await page.unroute(scripts);
  }
  await page.locator("form:visible").getByRole("button", { name: "Sign in", exact: true }).click();
  await auth.dashboard(page, credentials);
});
