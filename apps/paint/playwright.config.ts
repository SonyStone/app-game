import { defineConfig } from '@playwright/test';
import { createServer } from 'node:net';

// Workers reload this config and inherit the runner's selected port.
if (!process.env.PAINT_URL && process.env.PAINT_E2E_PORT === undefined) {
  process.env.PAINT_E2E_PORT = String(await freePort());
}

const port = Number(process.env.PAINT_E2E_PORT);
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

/** Asks the OS for an available loopback port for this run's Vite server. */
async function freePort() {
  const socket = createServer();
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const address = socket.address();
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  if (!address || typeof address === 'string') {
    throw new Error('Could not allocate a loopback port for Paint E2E.');
  }

  return address.port;
}
