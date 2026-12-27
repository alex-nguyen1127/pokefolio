import { test, expect } from "./auth-fixtures";

// Synthetic products and cards only; card images are answered here.
test.beforeEach(async ({ context, baseURL }) => {
  await context.route(url => url.origin !== new URL(baseURL!).origin, route =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="7"/>' }));
});

test("portfolio-28 a refused pull is saved once on retry, and a tab recheck keeps the form and sends nothing", async ({ page, auth, baseURL }) => {
  const credentials = await auth.seed(); await auth.login(page, credentials);
  const user = (await (await page.request.get("/api/auth/me")).json()).id as string;
  const path = `/api/users/${user}/portfolio/transactions`;
  // The browser's local date, which the pages send.
  const traded_on = await page.evaluate(() => {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
  });
  for (const type of ["BUY", "OPEN"]) {
    const response = await page.request.post(path, {
      headers: { Origin: baseURL! },
      data: { sealed_product_id: "sealed-tin", type, quantity: 1, traded_on, ...(type === "BUY" ? { price_per_unit: "18.00" } : {}) },
    });
    expect(response.status()).toBe(201);
  }
  auth.stage("assertions");
  const main = page.locator("main:visible");
  const field = (name: string) => main.getByLabel(name, { exact: true });
  const save = main.getByRole("button", { name: "Save pulled card", exact: true });
  await page.goto("/dashboard/holdings/sealed/sealed-tin");
  await main.getByRole("button", { name: /^Add pulled cards/ }).click();
  await field("Pulled card name").fill("Testmon 24");
  await main.getByRole("button", { name: "Find card", exact: true }).click();
  await main.getByRole("button", { name: /Testmon 24/ }).click();
  await expect(main.getByText("Loading printings…")).toHaveCount(0);

  auth.allow(path, 409);
  await page.route(url => url.pathname === path, route => route.fulfill({ status: 409, json: { detail: "Conflict" } }), { times: 1 });
  await save.click();
  await expect(main.getByRole("alert")).toContainText("Not saved");

  // Returning to the tab: hidden until checked, nothing else asked meanwhile.
  await field("Quantity").fill("3");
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
  await expect(field("Quantity")).toBeHidden();
  await expect(page.getByRole("button", { name: "Save pulled card" })).toHaveCount(0);
  expect(sent).toEqual([]);
  release();
  await expect(field("Quantity")).toHaveValue("3");

  await save.click();
  await expect(main.getByTestId("pulls-saved")).toContainText("3 × Testmon 24");
  await expect(main.getByRole("list", { name: /Cards pulled on/ }).getByRole("listitem")).toHaveCount(1);
});
