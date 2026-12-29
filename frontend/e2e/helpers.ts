import { expect, type Page } from "@playwright/test";

export const PASSWORD = "catalog-demo";
export const USERS = {
  admin: "admin@example.com",
  steward: "steward@example.com",
  viewer: "viewer@example.com",
} as const;

export async function login(page: Page, who: keyof typeof USERS) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(USERS[who]);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Good (morning|afternoon|evening)/);
}

export async function logout(page: Page) {
  await page.context().clearCookies();
}
