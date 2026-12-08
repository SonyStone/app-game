import { defineConfig } from '@playwright/test';

const port = Number(process.env.PAINT_E2E_PORT ?? 3130);
const localURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL: process.env.PAINT_URL ?? localURL,
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    actionTimeout: 15_000,
    launchOptions: {
      args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  webServer: process.env.PAINT_URL
    ? undefined
    : {
        command: `pnpm exec vite --host 127.0.0.1 --port ${port} --strictPort`,
        url: localURL,
        reuseExistingServer: false
      }
});
