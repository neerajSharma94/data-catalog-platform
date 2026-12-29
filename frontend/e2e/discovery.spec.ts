import { expect, test } from "@playwright/test";

import { login } from "./helpers";

test("search tolerates typos, filters by facet and opens a dataset's lineage", async ({ page }) => {
  await login(page, "viewer");

  // Typo-tolerant search from the global search box.
  await page.getByRole("combobox", { name: "Search datasets" }).fill("custmer");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=custmer/);
  await expect(page.getByRole("heading", { name: /Customers/ }).first()).toBeVisible();

  // Disjunctive facet: tick "Certified" and the chip appears.
  const certified = page.getByRole("complementary", { name: "Filters" }).getByLabel(/^Certified/);
  await certified.click();
  await expect(page).toHaveURL(/certified=true/);
  await expect(certified).toBeChecked();
  await expect(page.getByRole("button", { name: /Certified/ }).first()).toBeVisible();

  // Open the canonical orders fact via search.
  await page.goto("/search?q=orders%20fact");
  await page
    .getByRole("link", { name: /Orders \(fact\)/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Orders (fact)" })).toBeVisible();

  await page.getByRole("tab", { name: /Schema/ }).click();
  await expect(page.getByRole("cell", { name: "order_id" })).toBeVisible();

  await page.getByRole("tab", { name: /Lineage/ }).click();
  const graph = page.getByTestId("lineage-graph");
  await expect(graph.locator(".react-flow__node")).not.toHaveCount(0);
  expect(await graph.locator(".react-flow__node").count()).toBeGreaterThan(5);

  // Impact analysis lists downstream datasets and the teams to notify.
  await page.getByRole("button", { name: "Impact analysis" }).click();
  const panel = page.getByTestId("impact-panel");
  await expect(panel.getByText("Teams to notify")).toBeVisible();
  await expect(panel.getByText("Downstream datasets")).toBeVisible();
});

test("command palette jumps to a dataset", async ({ page }) => {
  await login(page, "viewer");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder("Search datasets or type a command…").fill("orders fact");
  await page
    .getByRole("option", { name: /Orders \(fact\)/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Orders (fact)" })).toBeVisible();
});
