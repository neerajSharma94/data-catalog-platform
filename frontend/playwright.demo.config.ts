import { defineConfig, devices } from "@playwright/test";

/**
 * Smoke test for the static GitHub Pages demo: serves the exported `out/` folder under the
 * same base path Pages uses (run `npm run build:demo` first). Set DEMO_URL to point it at a
 * deployed copy instead. Locally this uses the installed Chrome; CI uses bundled Chromium.
 */
const port = 3103;
const external = process.env.DEMO_URL;

export default defineConfig({
  testDir: "./e2e-demo",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report-demo" }]] : "list",
  use: {
    baseURL: (external ?? `http://localhost:${port}/data-catalog-platform`).replace(/\/?$/, "/"),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: external
    ? undefined
    : {
        command: `node scripts/serve-demo.mjs ${port}`,
        url: `http://localhost:${port}/data-catalog-platform/`,
        reuseExistingServer: !process.env.CI,
      },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        channel: process.env.CI ? undefined : "chrome",
      },
    },
  ],
});
