import { randomUUID } from "node:crypto";
import { test, expect, latch } from "./auth-fixtures";

const synthetic = () => ({ email: `e2e-${randomUUID()}@example.com`, password: `  Synthetic ${randomUUID()}  ` });
const form = (page: import("@playwright/test").Page) => page.locator("form:visible");
const signOut = (page: import("@playwright/test").Page) => page.getByRole("button", { name: "Sign out", exact: true });

test("auth-01 real registration, login, cookies, refresh and context isolation", async ({ page, context, auth, baseURL }) => {
  const credentials = synthetic(); auth.stage("registration");
  await page.goto("/");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Create account", exact: true }).click();
  await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
  await form(page).getByLabel("Confirm password", { exact: true }).fill(credentials.password);
  await form(page).getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?registered=1$/);
  await expect(page.getByText("Account created. Sign in to continue.", { exact: true })).toBeVisible();
  expect((await context.cookies()).some(cookie => cookie.name === "pokefolio_session")).toBe(false);
  expect((await context.request.get("/api/auth/me")).status()).toBe(401);
  auth.stage("login");
  const response = page.waitForResponse(value => value.url().endsWith("/api/auth/login") && value.request().method() === "POST");
  await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
  await form(page).getByRole("button", { name: "Sign in", exact: true }).click();
  const loggedIn = await response;
  expect(loggedIn.status()).toBe(200);
  const header = await loggedIn.headerValue("set-cookie");
  expect(/(?:^|;)\s*Domain=/i.test(header ?? "")).toBe(false);
  await auth.dashboard(page, credentials);
  auth.stage("cookies");
  const cookie = (await context.cookies()).find(value => value.name === "pokefolio_session");
  expect(Boolean(cookie)).toBe(true);
  expect({ httpOnly: cookie?.httpOnly, sameSite: cookie?.sameSite, path: cookie?.path, secure: cookie?.secure,
    hostOnly: cookie?.domain === new URL(baseURL!).hostname }).toEqual({ httpOnly: true, sameSite: "Lax", path: "/", secure: false, hostOnly: true });
  expect(await page.evaluate(() => document.cookie.includes("pokefolio_session"))).toBe(false);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  await page.reload(); await auth.dashboard(page, credentials);
  const tab = await context.newPage(); await tab.goto("/dashboard"); await auth.dashboard(tab, credentials);
  const isolated = await auth.newContext(); const anonymous = await isolated.newPage();
  await anonymous.goto("/dashboard"); await expect(anonymous).toHaveURL(/\/login\?next=%2Fdashboard$/);
});

test("auth-02 registration validation and recovery", async ({ page, auth }) => {
  auth.stage("validation"); let requests = 0;
  page.on("request", request => { if (request.url().endsWith("/api/auth/register") && request.method() === "POST") requests++; });
  await page.goto("/register");
  await form(page).getByLabel("Email address", { exact: true }).fill("invalid");
  await form(page).getByLabel("Password", { exact: true }).fill("short");
  await form(page).getByLabel("Confirm password", { exact: true }).fill("different");
  await form(page).getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.locator("#register-email-error:visible")).toHaveText("Enter a valid email address.");
  await expect(page.locator("#register-password-error:visible")).toHaveText("Use between 12 and 128 characters.");
  await expect(page.locator("#register-confirm-password-error:visible")).toHaveText("Passwords must match.");
  expect(requests).toBe(0);
  const credentials = synthetic();
  await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
  await form(page).getByLabel("Confirm password", { exact: true }).fill(credentials.password);
  await form(page).getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?registered=1$/); expect(requests).toBe(1);
});

test("auth-03 duplicate registration, generic bad credentials and correction", async ({ page, auth }) => {
  const credentials = await auth.seed(); auth.allow("/api/auth/register", 409); auth.allow("/api/auth/login", 401);
  auth.stage("registration"); await page.goto("/register");
  await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
  await form(page).getByLabel("Confirm password", { exact: true }).fill(credentials.password);
  await form(page).getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.locator("#register-email-error:visible")).toHaveText("This email address is already registered.");
  auth.stage("login"); await page.goto("/login");
  await form(page).getByLabel("Email address", { exact: true }).fill("invalid");
  await form(page).getByLabel("Password", { exact: true }).fill("short");
  await form(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("#login-email-error:visible")).toHaveText("Enter a valid email address.");
  await expect(page.locator("#login-password-error:visible")).toHaveText("Use between 12 and 128 characters.");
  await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form(page).getByLabel("Password", { exact: true }).fill("Incorrect synthetic password");
  await form(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(form(page).getByRole("alert")).toHaveText("Invalid email or password.");
  await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
  await form(page).getByRole("button", { name: "Sign in", exact: true }).click(); await auth.dashboard(page, credentials);
});

test("auth-04 held real requests prevent duplicate registration and login", async ({ page, auth }) => {
  const credentials = synthetic(); await page.goto("/register");
  for (const [label, value] of [["Email address", credentials.email], ["Password", credentials.password], ["Confirm password", credentials.password]]) await form(page).getByLabel(label, { exact: true }).fill(value);
  for (const operation of ["register", "login"]) {
    auth.stage(operation === "register" ? "registration" : "login");
    if (operation === "login") {
      await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
      await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
    }
    const entered = latch(); const gate = latch(); let count = 0;
    await page.route(`**/api/auth/${operation}`, async route => { count++; entered.release(); await gate.promise; await route.continue(); });
    try {
      await form(page).getByRole("button", { name: operation === "register" ? "Create account" : "Sign in", exact: true }).click();
      await entered.promise;
      await expect(form(page).locator('button[type="submit"]')).toBeDisabled();
      await form(page).evaluate(node => { node.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); node.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      expect(count).toBe(1);
    } finally { gate.release(); }
    if (operation === "register") await expect(page).toHaveURL(/\/login\?registered=1$/);
    else await auth.dashboard(page, credentials);
    await page.unroute(`**/api/auth/${operation}`);
  }
});

test("auth-05 real rate limit and deterministic cooldown recovery", async ({ page, auth }) => {
  auth.stage("rate-limit"); await auth.seed(); await auth.seed(); await auth.seed();
  auth.allow("/api/auth/register", 429); await page.clock.install(); await page.goto("/register");
  const credentials = synthetic();
  for (const [label, value] of [["Email address", credentials.email], ["Password", credentials.password], ["Confirm password", credentials.password]]) await form(page).getByLabel(label, { exact: true }).fill(value);
  const response = page.waitForResponse(value => value.url().endsWith("/api/auth/register"));
  await form(page).getByRole("button", { name: "Create account", exact: true }).click();
  const limited = await response; expect(limited.status()).toBe(429);
  expect(Number(await limited.headerValue("retry-after")) > 0).toBe(true);
  await expect(form(page).locator('button[type="submit"]')).toBeDisabled();
  await auth.flags({ clockOffset: 61 }); await page.clock.fastForward(61_000);
  await expect(form(page).getByRole("button", { name: "Create account", exact: true })).toBeEnabled();
  await form(page).getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?registered=1$/);
});

test("auth-06 real UI logout, pending lock, cookie deletion and revoked replay", async ({ page, context, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials); auth.stage("logout");
  const original = (await context.cookies()).find(cookie => cookie.name === "pokefolio_session")!;
  const entered = latch(); const gate = latch(); let count = 0;
  await page.route("**/api/auth/logout", async route => { count++; entered.release(); await gate.promise; await route.continue(); });
  try {
    await signOut(page).click(); await entered.promise;
    await expect(page.getByRole("button", { name: "Signing out…", exact: true })).toBeDisabled();
    await page.locator('nav[aria-label="Account"] button').evaluate(node => { node.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(count).toBe(1);
  } finally { gate.release(); }
  await expect(page).toHaveURL(/\/login$/);
  expect((await context.cookies()).some(cookie => cookie.name === "pokefolio_session")).toBe(false);
  expect(await page.locator("body").evaluate((node, email) => node.textContent?.includes(email) ?? false, credentials.email)).toBe(false);
  await page.goto("/dashboard"); await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
  const replay = await auth.newContext(); await replay.addCookies([original]);
  expect((await replay.request.get("/api/auth/me")).status()).toBe(401);
  const tab = await replay.newPage(); await tab.goto("/dashboard"); await expect(tab).toHaveURL(/\/login\?next=%2Fdashboard$/);
});

test("auth-07 logout preserves independent same-account and other-user sessions", async ({ page, auth }) => {
  const first = await auth.seed(); const second = await auth.seed();
  await auth.login(page, first);
  const independent = await auth.newContext(); const same = await independent.newPage(); await auth.login(same, first);
  const another = await auth.newContext(); const other = await another.newPage(); await auth.login(other, second);
  await signOut(page).click(); await expect(page).toHaveURL(/\/login$/);
  await same.reload(); await auth.dashboard(same, first); await other.reload(); await auth.dashboard(other, second);
  expect(await other.locator("body").evaluate((node, email) => node.textContent?.includes(email) ?? false, first.email)).toBe(false);
});

for (const operation of ["expire", "revoke"] as const) {
  test(`auth-${operation === "expire" ? "08" : "09"} invalidated session cannot authorize requests`, async ({ page, context, auth }) => {
    const credentials = await auth.seed(); await auth.login(page, credentials);
    auth.invalidate(credentials.email, operation);
    expect((await context.request.get("/api/auth/me")).status()).toBe(401);
    await page.reload(); await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
    await expect(page.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toHaveCount(0);
  });
}

test("auth-10 already revoked logout receives 401 and exits safely", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials); auth.invalidate(credentials.email, "revoke");
  auth.allow("/api/auth/logout", 401); await signOut(page).click(); await expect(page).toHaveURL(/\/login$/);
});

test("auth-11 Back and Forward after logout never restore private identity", async ({ page, auth }) => {
  const credentials = await auth.seed();
  await page.goto("/");
  await page.addInitScript(() => { Object.assign(window, { __e2eRestored: false }); window.addEventListener("pageshow", event => { if (event.persisted) Object.assign(window, { __e2eRestored: true }); }); });
  await auth.login(page, credentials);
  auth.stage("history");
  auth.stage("history-home");
  await page.getByRole("link", { name: "PokéFolio home" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "A little more perspective on every card.", exact: true })).toBeVisible();
  auth.stage("history-dashboard");
  expect((await page.context().request.get("/api/auth/me")).status()).toBe(200);
  const homeNav = page.getByRole("navigation", { name: "Main" });
  const rootState = await homeNav.getByRole("link", { name: "Sign in", exact: true }).count() ? "anonymous" :
    await homeNav.getByRole("link", { name: "Dashboard", exact: true }).count() ? "authenticated" : "pending";
  test.info().annotations.push({ type: "home-snapshot", description: rootState });
  await homeNav.getByRole("link", { name: "Dashboard", exact: true }).click(); await auth.dashboard(page, credentials);
  await signOut(page).click(); await expect(page).toHaveURL(/\/login$/);
  auth.allow("/api/auth/me", 401);
  auth.stage("history-back"); await page.goBack({ waitUntil: "commit" }); await page.goBack({ waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toHaveCount(0);
  expect(await page.locator("body").evaluate((node, email) => node.textContent?.includes(email) ?? false, credentials.email)).toBe(false);
  auth.stage("history-forward"); await page.goForward({ waitUntil: "commit" }); await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toHaveCount(0);
  const restored = await page.evaluate(() => Boolean((window as unknown as { __e2eRestored?: boolean }).__e2eRestored));
  test.info().annotations.push({ type: "history-result", description: restored ? "bfcache observed" : "bfcache not observed" });
  await page.goto("/dashboard"); await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
});

test("auth-12 shared tabs clear on logout before activation", async ({ page, context, auth }) => {
  auth.allow("/api/auth/me", 401);
  const credentials = await auth.seed();
  await (await context.newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await page.bringToFront(); await auth.login(page, credentials);
  const tab = await context.newPage();
  await (await context.newCDPSession(tab)).send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await tab.goto("/dashboard"); await auth.dashboard(tab, credentials);
  await page.bringToFront(); await signOut(page).click(); await expect(page).toHaveURL(/\/login$/);
  auth.allow("/api/auth/me", 401);
  auth.stage("cross-tab");
  await expect(tab.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toHaveCount(0);
  test.info().annotations.push({ type: "cross-tab-result", description: "cleared before activation" });
  await tab.bringToFront();
  await expect(tab).toHaveURL(/\/login\?next=%2Fdashboard$/);
  await tab.goto("/dashboard"); await expect(tab).toHaveURL(/\/login\?next=%2Fdashboard$/);
});

test("auth-13 same-context account switch and independent user isolation", async ({ page, context, auth }) => {
  auth.allow("/api/auth/me", 401);
  const first = await auth.seed(); const second = await auth.seed();
  await (await context.newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await page.bringToFront(); await auth.login(page, first);
  const tab = await context.newPage();
  await (await context.newCDPSession(tab)).send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await tab.goto("/dashboard"); await auth.dashboard(tab, first);
  const independent = await auth.newContext(); const other = await independent.newPage(); await auth.login(other, first);
  await page.bringToFront(); await signOut(page).click(); await expect(page).toHaveURL(/\/login$/);
  await auth.login(page, second);
  expect(await page.locator("body").evaluate((node, email) => node.textContent?.includes(email) ?? false, first.email)).toBe(false);
  auth.stage("cross-tab"); await tab.bringToFront(); await tab.goto("/dashboard"); await auth.dashboard(tab, second);
  expect(await tab.locator("body").evaluate((node, email) => node.textContent?.includes(email) ?? false, first.email)).toBe(false);
  await other.reload(); await auth.dashboard(other, first);
});

test("auth-14 validated returns and already-authenticated unsafe redirects stay local", async ({ page, auth, baseURL }) => {
  const credentials = await auth.seed(); await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
  await auth.login(page, credentials, "/login?next=%2Fdashboard%3Fview%3Dcollection");
  await expect(page).toHaveURL(/\/dashboard\?view=collection$/);
  auth.stage("redirects");
  for (const destination of ["https://example.invalid/", "//example.invalid/", "/dashboard/%2e%2e/login", "/dashboard/%252f%252fexample.invalid"]) {
    await page.goto(`/login?${new URLSearchParams({ next: destination })}`);
    await expect(page).toHaveURL(`${baseURL}/dashboard`);
  }
  await signOut(page).click(); await expect(page).toHaveURL(/\/login$/);
  await auth.login(page, credentials, `/login?${new URLSearchParams({ next: "https://example.invalid/" })}`);
  await expect(page).toHaveURL(`${baseURL}/dashboard`);
});

test("auth-15 controlled backend outage and login/logout recovery", async ({ page, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  auth.stage("outage"); await auth.flags({ sessionUnavailable: true }); await page.reload();
  await expect(page.getByText("We couldn’t verify your session. Please try again. This does not mean you have been signed out.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome to your dashboard", exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboard$/);
  await auth.flags({ sessionUnavailable: false }); await page.getByRole("button", { name: "Try again", exact: true }).click(); await auth.dashboard(page, credentials);
  auth.stage("logout");
  let confirmedAfterFailure = 0;
  let logoutRejected = false;
  page.on("response", response => {
    if (response.url().endsWith("/api/auth/logout") && response.status() === 503) logoutRejected = true;
    if (logoutRejected && response.url().endsWith("/api/auth/me") && response.status() === 200) confirmedAfterFailure++;
  });
  await auth.flags({ logoutUnavailable: true }); auth.allow("/api/auth/logout", 503);
  await signOut(page).click(); await expect(page.getByRole("navigation", { name: "Account" }).getByRole("alert")).toContainText("couldn’t confirm sign-out");
  await expect(page).toHaveURL(/\/dashboard$/); await expect(page.getByRole("button", { name: "Try signing out again", exact: true })).toBeVisible();
  expect((await page.context().request.get("/api/auth/me")).status()).toBe(200);
  const account = page.getByRole("navigation", { name: "Account" });
  await expect.poll(async () => {
    const text = await account.textContent();
    return text?.includes("Last verified account:") || text?.includes("Signed in as");
  }).toBe(true);
  if ((await account.textContent())?.includes("Signed in as")) expect(confirmedAfterFailure > 0).toBe(true);
  auth.stage("recovery");
  await auth.flags({ logoutUnavailable: false }); await page.getByRole("button", { name: "Try signing out again", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await auth.flags({ loginUnavailable: true }); auth.allow("/api/auth/login", 503);
  await form(page).getByLabel("Email address", { exact: true }).fill(credentials.email);
  await form(page).getByLabel("Password", { exact: true }).fill(credentials.password);
  await form(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(form(page).getByRole("alert")).toContainText("couldn't confirm sign-in");
  await auth.flags({ loginUnavailable: false }); await form(page).getByRole("button", { name: "Sign in", exact: true }).click(); await auth.dashboard(page, credentials);
});

test("auth-16 intercepted lost logout response still leaves real revocation effective", async ({ page, context, auth }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials); auth.stage("logout");
  const original = (await context.cookies()).find(cookie => cookie.name === "pokefolio_session")!;
  auth.allow("/api/auth/logout", "network");
  await page.route("**/api/auth/logout", async route => {
    const response = await route.fetch(); expect(response.status()).toBe(204);
    await context.addCookies([original]); // Compensate for route.fetch applying Set-Cookie internally.
    // The real backend committed; only delivery to this browser is interrupted.
    await route.abort("failed");
  });
  await signOut(page).click(); await expect(page.getByRole("navigation", { name: "Account" }).getByRole("alert")).toContainText("couldn’t confirm sign-out");
  expect((await context.request.get("/api/auth/me")).status()).toBe(401);
  const replay = await auth.newContext(); await replay.addCookies([original]);
  expect((await replay.request.get("/api/auth/me")).status()).toBe(401);
  await page.unroute("**/api/auth/logout");
  auth.allow("/api/auth/logout", 401); await page.getByRole("button", { name: "Try signing out again", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/dashboard"); await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
});
