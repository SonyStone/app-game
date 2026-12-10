import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

/**
 * Starts a private Vite child and, for Paint, warms the editor and harness in Chrome.
 * Set `crossOriginIsolated` to override the child's COOP and COEP setting.
 * `cwd` selects another app. Set `warm` false when that app does not serve Paint's pages.
 */
export async function startBrowserServer({ preview = false, channel = 'chrome', crossOriginIsolated, cwd, warm = true } = {}) {
  const cache = await mkdtemp(join(process.env.PAINT_BROWSER_CACHE_PARENT || tmpdir(), 'paint-browser-vite-'));
  const env = { ...process.env, NODE_ENV: preview ? 'production' : 'development' };
  if (crossOriginIsolated !== undefined) {
    env.PAINT_CROSS_ORIGIN_ISOLATED = crossOriginIsolated ? '1' : '0';
  }
  const directory = cwd ?? fileURLToPath(new URL('../../', import.meta.url));
  const host = fork(new URL('./viteHost.mjs', import.meta.url), [cache, preview ? 'preview' : 'dev', channel, warm ? 'paint' : 'skip'], {
    cwd: directory,
    env,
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
