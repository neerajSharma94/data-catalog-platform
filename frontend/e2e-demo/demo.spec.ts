import { expect, test, type Page } from "@playwright/test";

/**
 * Smoke test for the static demo build: no backend, everything served from the Pages export.
 * Each test gets a fresh browser context, so it starts from the seeded fixture.
 */

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
  });
  return errors;
}

test("signs in automatically and searches with typo tolerance", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("./");
  await expect(page.getByText("Live demo: runs entirely in your browser")).toBeVisible();
  await expect(page.getByLabel("Demo persona")).toHaveValue("steward@example.com");

  const box = page.getByRole("combobox", { name: "Search datasets" });
  await box.fill("ord");
  await expect(page.getByRole("listbox").getByRole("option", { name: /Orders \(fact\)/ })).toBeVisible();
  await box.fill("ordrs");
  await box.press("Enter");
  await expect(page).toHaveURL(/\/search\/\?q=ordrs/);
  await expect(page.getByRole("heading", { name: "Orders (fact)" }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("dataset page: lineage, impact analysis and a versioned edit", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("./search/?q=orders%20fact");
  await page
    .getByRole("link", { name: /Orders \(fact\)/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Orders (fact)" })).toBeVisible();

  await page.getByRole("tab", { name: /Lineage/ }).click();
  await expect(page.getByTestId("lineage-graph").locator(".react-flow__node").first()).toBeVisible();
  await page.getByRole("button", { name: "Impact analysis" }).click();
  await expect(page.getByTestId("impact-panel").getByText("Teams to notify")).toBeVisible();

  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Tags").fill("core-model, sales, smoke-test");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("tab", { name: /History/ }).click();
  await expect(page.getByText("Changed tags").first()).toBeVisible();

  // Deep links survive a reload on a static host.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Orders (fact)" })).toBeVisible();
  await expect(page.getByText("Changed tags").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a stale edit from another tab is rejected", async ({ page, context }) => {
  await page.goto("./search/?q=orders%20fact");
  await page
    .getByRole("link", { name: /Orders \(fact\)/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Orders (fact)" })).toBeVisible();

  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.getByRole("heading", { level: 1, name: "Orders (fact)" })).toBeVisible();

  await page.getByRole("button", { name: "Edit" }).click();
  await other.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Title").fill("Orders (fact) from tab A");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Orders (fact) from tab A" })).toBeVisible();

  await other.getByLabel("Title").fill("Orders (fact) from tab B");
  await other.getByRole("button", { name: "Save changes" }).click();
  await expect(other.getByText("Dataset was modified by someone else").first()).toBeVisible();
});

test("dashboards, quality, access requests and the command palette", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("./dashboards/");
  await page.getByText("Commerce data health").first().click();
  await expect(page).toHaveURL(/\/dashboards\/[0-9a-f-]+\/$/);
  await expect(page.locator(".recharts-surface").first()).toBeVisible();

  await page.goto("./quality/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto("./access-requests/?scope=inbox");
  await expect(page.getByRole("button", { name: "Approve" }).first()).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder("Search datasets or type a command…").fill("daily sales");
  await page
    .getByRole("option", { name: /Daily Sales/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/datasets\/[0-9a-f-]+\/$/);
  expect(errors).toEqual([]);
});

test("persona switcher and reset", async ({ page }) => {
  await page.goto("./admin/");
  await page.getByLabel("Demo persona").selectOption("viewer@example.com");
  await expect(page.getByText("Admins only")).toBeVisible();
  await page.getByLabel("Demo persona").selectOption("admin@example.com");
  await expect(page.getByText("Admins only")).toBeHidden();

  await page.getByRole("button", { name: "Reset demo data" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Reset/ }).click();
  await expect(page.getByLabel("Demo persona")).toHaveValue("steward@example.com");
});
