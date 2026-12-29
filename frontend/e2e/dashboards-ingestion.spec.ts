import { expect, test } from "@playwright/test";

import { login } from "./helpers";

test("create a dashboard and add chart and note tiles", async ({ page }) => {
  await login(page, "steward");
  await page.goto("/dashboards");
  await page.getByRole("button", { name: "New dashboard" }).click();
  const name = `E2E dashboard ${Date.now().toString(36)}`;
  await page.getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  // Note tile
  await page.getByRole("button", { name: "Add tile" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: /Note/ }).click();
  await dialog.getByLabel("Title").fill("Read me");
  await dialog.getByLabel("Note (Markdown)").fill("Check **freshness** first.");
  await dialog.getByRole("button", { name: "Add tile" }).click();
  await expect(page.getByTestId("dashboard-tile").filter({ hasText: "Read me" })).toBeVisible();

  // Chart tile with a dataset picked from search-as-you-type
  await page.getByRole("button", { name: "Add tile" }).click();
  await dialog.getByLabel("Title").fill("Orders volume");
  await dialog.getByPlaceholder(/Search datasets/).fill("orders fact");
  await dialog
    .getByRole("button", { name: /Orders \(fact\)/ })
    .first()
    .click();
  await dialog.getByRole("button", { name: "Add tile" }).click();
  const chart = page.getByTestId("dashboard-tile").filter({ hasText: "Orders volume" });
  await expect(chart.locator(".recharts-surface").first()).toBeVisible();

  // Persisted
  await page.reload();
  await expect(page.getByTestId("dashboard-tile")).toHaveCount(2);
});

test("scan the sample warehouse and watch the job finish", async ({ page }) => {
  await login(page, "steward");
  await page.goto("/ingestion");
  await page.getByRole("button", { name: "New job" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start scan" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText("Succeeded")).toBeVisible({ timeout: 45_000 });
  await expect(drawer.getByText(/Created|Updated|Unchanged/).first()).toBeVisible();
});
