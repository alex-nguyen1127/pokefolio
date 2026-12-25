import { expect, test } from "@playwright/test";

// No registration/login mutations or credentials in this infrastructure smoke.
test("public pages hydrate and anonymous dashboard access redirects", async ({ page }, testInfo) => {
  const faults: string[] = [];
  page.on("pageerror", () => faults.push("uncaught browser exception"));
  page.on("console", message => {
    if (message.type() === "error") faults.push("unexpected console error");
    else if (message.type() === "warning" && /hydrat|did not match|server.rendered/i.test(message.text())) faults.push("hydration warning");
  });
  const stage = (description: string) => {
    testInfo.annotations.push({ type: "smoke-stage", description });
  };

  stage("homepage");
  await page.goto("/");
  await expect(page).toHaveTitle(/PokéFolio/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("A little more perspective on every card.");
  const navigation = page.getByRole("navigation", { name: "Main" });
  await expect(navigation.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/login");
  await expect(navigation.getByRole("link", { name: "Create account", exact: true })).toHaveAttribute("href", "/register");

  stage("registration navigation and hydration");
  await navigation.getByRole("link", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  const registrationForm = page.locator("form:visible");
  await expect(registrationForm).toHaveCount(1);
  await expect(registrationForm.getByLabel("Email address", { exact: true })).toBeVisible();
  await expect(registrationForm.getByLabel("Confirm password", { exact: true })).toBeVisible();
  await registrationForm.getByRole("button", { name: "Show passwords", exact: true }).click();
  await expect(registrationForm.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  await registrationForm.getByRole("button", { name: "Hide passwords", exact: true }).click();

  stage("login navigation and hydration");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sign in", exact: true }).click();
  stage("login URL");
  await expect(page).toHaveURL(/\/login$/);
  stage("login heading");
  const loginHeadings = page.getByRole("heading", { name: "Welcome back", exact: true });
  try {
    // Wait for the streamed route to settle before strict single-element checks.
    await expect(loginHeadings).toHaveCount(1);
    await expect(loginHeadings).toBeVisible();
  } catch (error) {
    const headings = await loginHeadings.all();
    const visibility = await Promise.all(headings.map(heading => heading.isVisible()));
    testInfo.annotations.push({ type: "smoke-count", description: `${headings.length} headings; ${visibility.filter(Boolean).length} visible` });
    throw error;
  }
  stage("login fields");
  const loginForm = page.locator("form:visible");
  await expect(loginForm).toHaveCount(1);
  await expect(loginForm.getByLabel("Email address", { exact: true })).toBeVisible();
  stage("login password contract");
  await expect(loginForm.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
  stage("login visibility hydration");
  await loginForm.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(loginForm.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");

  stage("direct anonymous dashboard request");
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
  stage("login heading");
  await expect(page.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome to your dashboard" })).toHaveCount(0);
  expect(faults, "No hydration, console, or uncaught browser errors").toEqual([]);
});
