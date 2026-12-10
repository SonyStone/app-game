import { defineConfig } from '@playwright/test';

export default defineConfig({
  globalSetup: './scripts/browser/server.mjs',
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [['./scripts/browser/deadlineReporter.mjs'], ['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL: process.env.PAINT_URL,
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    actionTimeout: 15_000,
    launchOptions: {
      args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  }
});
