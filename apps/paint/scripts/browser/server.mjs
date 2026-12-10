import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killTree } from './processTree.mjs';

/** Playwright global setup. Workers inherit the bound URL when they load the config. */
export default async function setup() {
  if (!process.env.PAINT_URL) {
    const server = await startBrowserServer();
    process.env.PAINT_URL = server.url;
    return () => {
      delete process.env.PAINT_URL;
      return server.close();
    };
  }
}

/** Starts an isolated Vite child. Readiness includes cold editor and harness initialization in Chrome. */
export async function startBrowserServer({ preview = false, channel = 'chrome' } = {}) {
  const cache = await mkdtemp(join(process.env.PAINT_BROWSER_CACHE_PARENT || tmpdir(), 'paint-browser-vite-'));
  const host = fork(new URL('./viteHost.mjs', import.meta.url), [cache, preview ? 'preview' : 'dev', channel], {
    cwd: new URL('../../', import.meta.url),
    env: { ...process.env, NODE_ENV: preview ? 'production' : 'development' },
    detached: true, stdio: ['ignore', 2, 2, 'ipc']
  });
  const exited = once(host, 'exit');
  try {
    const [url] = await Promise.race([
      once(host, 'message', { signal: AbortSignal.timeout(90_000) }),
      exited.then(([code, signal]) => { throw new Error(`Paint Vite host exited during startup (${signal ?? code}).`); })
    ]);
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }

  async function close() {
    const deadline = setTimeout(() => killTree(host.pid), 5_000);
    try {
      if (host.connected) {
        host.disconnect();
      }
      await exited;
    } finally {
      clearTimeout(deadline);
      await rm(cache, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
