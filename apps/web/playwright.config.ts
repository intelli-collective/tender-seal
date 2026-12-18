import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./test",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 120_000,
  use: {
    baseURL: process.env.APP_ORIGIN ?? "http://localhost:3000",
    actionTimeout: 15_000,
    trace: "retain-on-failure",
    launchOptions: process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : undefined,
  },
});
