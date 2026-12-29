import { expect, test } from "@playwright/test";

import { login, logout } from "./helpers";

test("steward registers a dataset, a viewer requests access and the steward approves it", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `E2E churn features ${suffix}`;

  // 1. Steward registers a dataset for their team.
  await login(page, "steward");
  await page.goto("/datasets/new");
  await page.getByLabel("Physical name").fill(`e2e_churn_features_${suffix}`);
  await page.getByLabel("Title").fill(title);
  await page.getByLabel(/Description/).fill("Features used by the **churn** model.");
  await page.getByLabel("Domain").fill("customer");
  await page.getByLabel("Tags").fill("e2e, ml");
  await page.getByRole("button", { name: "Register dataset" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const datasetUrl = page.url();

  // Edits are versioned.
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Tags").fill("e2e, ml, gold");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("tab", { name: /History/ }).click();
  await expect(page.getByText("Changed tags")).toBeVisible();

  // 2. A viewer requests read access.
  await logout(page);
  await login(page, "viewer");
  await page.goto(datasetUrl);
  await page.getByRole("button", { name: "Request access" }).click();
  await page.getByLabel("Why do you need access?").fill("Retention analysis for the product team.");
  await page.getByRole("button", { name: "Submit request" }).click();
  await expect(page.getByRole("button", { name: "Request pending" })).toBeVisible();

  // 3. The owning steward approves it from their review queue.
  await logout(page);
  await login(page, "steward");
  await page.goto("/access-requests?scope=inbox");
  const row = page.getByTestId("access-request").filter({ hasText: title });
  await row.getByRole("button", { name: "Approve" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await expect(row).toHaveCount(0);

  // 4. The viewer now appears in the dataset's active grants.
  await page.goto(`${datasetUrl}?tab=access`);
  await expect(page.getByText("Hannah Kim")).toBeVisible();
});

test("viewers cannot reach steward-only actions", async ({ page }) => {
  await login(page, "viewer");
  await page.goto("/datasets/new");
  await expect(page.getByText("Stewards only")).toBeVisible();
  await page.goto("/admin");
  await expect(page.getByText("Admins only")).toBeVisible();
});
