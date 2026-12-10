/**
 * Opens a Paint tab in Chrome with WebGPU, prints one JSON line, and holds
 * the processes until SIGINT, SIGTERM or SIGHUP.
 *
 * Vite listens on a free loopback port unless `--url` names a server that is
 * already running. Chrome is headless unless `--headed` is set. `--path` is
 * resolved against that origin and defaults to `/`.
 *
 *   node scripts/paint-session.mjs
 *   node scripts/paint-session.mjs --headed --path '/?paintThread=main'
 *   node scripts/paint-session.mjs --url http://127.0.0.1:3030
 *   pnpm --filter @app-game/paint paint:session -- --headed
 *
 * Stdout is one JSON object and nothing else:
 * `{ url, cdpEndpoint, wsEndpoint, pid, vitePid, sessionId, adapter, ready }`.
 * `pid` is Chrome. `vitePid` is the Vite child and is omitted with `--url`. `adapter` is
 * `{ vendor, architecture }` from `navigator.gpu.requestAdapter()`. `ready`
 * is true only after `window.__paintDebug.getState().ready`.
 *
 * Attach from Playwright. `browser.close()` disconnects and leaves Chrome up.
 * The IPC host removes its Chrome profile and closes its Vite server on shutdown.
 *
 *   import { chromium } from '@playwright/test';
 *   const browser = await chromium.connectOverCDP(session.cdpEndpoint);
 *   const page = browser.contexts()[0].pages()[0];
 *   await page.evaluate(() => window.__paintDebug.getState());
 *   await browser.close();
 *
 * `wsEndpoint` is Chrome's `webSocketDebuggerUrl`. A DevTools client can use
 * `cdpEndpoint` (`http://127.0.0.1:<port>`) with `connectOverCDP` or its own
 * DevTools websocket. MCP launches pass `--no-cdp` unless the caller requests CDP.
 * With that flag Chrome uses its private pipe and the report omits both endpoints.
 *
 * Exit 0 after a signal or a clean stop. Exit 3 when Chrome has no WebGPU
 * adapter, after the processes started here are closed. Any other failure
 * exits 1.
 */
import { chromium } from '@playwright/test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { canonicalWorktreeRoot } from './paint-devtools/credential.mjs';
import { launchLeaseProtocol, sessionStartupMs } from './paint-devtools/limits.mjs';
import { killTree } from './browser/processTree.mjs';

const paintRoot = fileURLToPath(new URL('../', import.meta.url));
if (process.send && process.argv[2] === '--session-host') {
  await hostUntilDisconnect(parseOptions(process.argv.slice(3)));
} else {
  await main();
}

/** Relay readiness and release Chrome on disconnect. A Vite host serving guests can outlive this process. */
async function main() {
  const args = process.argv.slice(2);
  const options = parseOptions(args);
  const cwd = process.send && !options.url ? join(canonicalWorktreeRoot(), 'apps/paint') : paintRoot;
  const host = fork(fileURLToPath(import.meta.url), ['--session-host', ...args], {
    cwd, env: { ...process.env, NODE_ENV: 'development' },
    detached: true, stdio: ['ignore', 2, 2, 'ipc']
  });
  const stop = () => {
    if (host.connected) {
      host.send('stop', () => {});
    }
  };
  for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP', 'disconnect']) {
    process.once(event, stop);
  }
  if (process.send && !process.connected) {
    stop();
  }

  const retained = new Promise(resolve => {
    host.on('message', report => {
      if (report === 'serving-guests') {
        resolve([0]);
      } else {
        process.stdout.write(`${JSON.stringify(report)}\n`);
      }
    });
  });
  const [code] = await Promise.race([once(host, 'exit'), retained]);
  if (host.connected) {
    host.disconnect();
    host.unref();
  }
  process.exitCode = code ?? 1;
  if (process.connected) {
    process.disconnect();
  }
}

/** The detached host owns Chrome, the profile, and only the Vite server it started. */
async function hostUntilDisconnect(options) {
  const stop = new AbortController();
  process.on('message', message => {
    if (message === 'stop') {
      stop.abort();
    }
  });
  process.once('disconnect', () => stop.abort());
  if (!process.connected) {
    stop.abort();
  }
  const stopped = waitForStop(stop.signal);
  const startupEndsAt = Date.now() + sessionStartupMs;
  const deadline = setTimeout(() => {
    console.error(`Paint session startup exceeded ${sessionStartupMs} ms.`);
    process.exitCode = 1;
    stop.abort();
  }, sessionStartupMs);
  let server;
  let cache;
  const guests = new Set();
  let guestsGone;
  let profile;
  let context;
  let pid;
  try {
    profile = await mkdtemp(join(tmpdir(), 'paint-session-chrome-'));
    if (!options.url && !stop.signal.aborted) {
      const { createServer } = await import('vite');
      cache = await mkdtemp(join(tmpdir(), 'paint-session-vite-'));
      server = await Promise.race([createServer({
        root: process.cwd(),
        cacheDir: cache,
        optimizeDeps: { entries: ['index.html', 'tests/browser/harness.html'] },
        server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false, watch: null }
      }), stopped]);
      if (!server) {
        return;
      }

      server.httpServer.on(launchLeaseProtocol, socket => {
        guests.add(socket);
        socket.once('close', () => {
          guests.delete(socket);
          if (!guests.size) {
            guestsGone?.();
          }
        });
      });
      await Promise.race([server.listen(), stopped]);
      await Promise.race([server.environments.client.depsOptimizer?.scanProcessing, stopped]);
    }
    if (stop.signal.aborted) {
      return;
    }

    const origin = options.url ?? server.resolvedUrls.local[0];
    const url = options.path ? new URL(options.path, origin).href : origin;
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless: !options.headed,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      timeout: Math.max(1, Math.min(45_000, startupEndsAt - Date.now())),
      args: [
        ...(options['no-cdp'] ? [] : ['--remote-debugging-port=0']),
        '--enable-unsafe-webgpu',
        ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])
      ]
    });
    if (stop.signal.aborted) {
      return;
    }

    context.once('close', () => stop.abort());
    const cdp = await Promise.race([chromeReport(context, profile, !options['no-cdp']), stopped]);
    if (!cdp) {
      return;
    }

    pid = cdp.pid;
    const page = context.pages()[0] ?? await context.newPage();
    const adapter = await Promise.race([openEditor(page, url), stopped]);
    if (stop.signal.aborted) {
      return;
    }

    const sessionId = await Promise.race([page.evaluate(() => window.paintDevtoolsConnector?.sessionId), stopped]);
    if (stop.signal.aborted) {
      return;
    }
    const report = {
      url,
      cdpEndpoint: cdp.cdpEndpoint,
      wsEndpoint: cdp.wsEndpoint,
      pid,
      ...(!options.url ? { vitePid: process.pid } : {}),
      sessionId,
      adapter,
      ready: true
    };
    clearTimeout(deadline);
    if (process.connected) {
      process.send(report, error => {
        if (error) {
          stop.abort();
        }
      });
      await stopped;
    }
  } catch (error) {
    if (!stop.signal.aborted) {
      process.exitCode = exitCodeOf(error);
      console.error(error instanceof Error ? error.message : error);
    }
  } finally {
    clearTimeout(deadline);
    const chromeClosed = releaseChrome(context, pid, profile);
    if (guests.size) {
      await chromeClosed;
      if (guests.size) {
        const drained = new Promise(resolve => { guestsGone = resolve; });
        if (process.connected) {
          process.send('serving-guests', () => {});
        }
        await drained;
      }
    }
    await Promise.all([chromeClosed, Promise.race([server?.close(), delay(1_500)])]);
    if (cache) {
      await rm(cache, { recursive: true, force: true, maxRetries: 3 });
    }
    process.exit(process.exitCode ?? 0);
  }
}

async function openEditor(page, url) {
  // Latch errors during navigation, but give the missing-adapter result precedence.
  const pageError = new Promise((resolve) => page.once('pageerror', resolve));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const adapter = await page.evaluate(async () => {
    const current = await navigator.gpu?.requestAdapter();
    if (!current) {
      return null;
    }

    return { vendor: current.info?.vendor ?? '', architecture: current.info?.architecture ?? '' };
  });
  if (!adapter) {
    throw exitError('Chrome did not return a WebGPU adapter.', 3);
  }

  await Promise.race([
    pageError.then((error) => {
      throw new Error(`Paint startup failed: ${error.message}`);
    }),
    page.waitForFunction(() => {
      const state = window.__paintDebug?.getState();
      const error = state?.recentErrors?.[0];
      if (error) {
        throw new Error(`Paint startup failed: ${error.message}`);
      }

      return state?.ready === true;
    }, undefined, { timeout: 60_000 })
  ]);
  return adapter;
}

function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      path: { type: 'string' },
      'no-cdp': { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false }
    }
  });
  if (values.url && !/^https?:\/\//.test(values.url)) {
    throw exitError('--url must start with http:// or https://.', 1);
  }

  return values;
}

/** Reads the OS-assigned port from this profile and the PID from this browser's own CDP connection. */
async function chromeReport(context, profile, exposePort) {
  const cdp = await context.browser().newBrowserCDPSession();
  try {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const pid = processInfo.find(info => info.type === 'browser')?.id;
    if (!pid) {
      throw new Error('Chrome did not report its process ID.');
    }
    if (!exposePort) {
      return { pid };
    }

    const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
    const [port, path] = active.trim().split(/\r?\n/);
    if (!/^\d+$/.test(port) || !path?.startsWith('/devtools/browser/')) {
      throw new Error('Chrome did not publish its DevTools endpoint and process ID.');
    }
    return { pid, cdpEndpoint: `http://127.0.0.1:${port}`, wsEndpoint: `ws://127.0.0.1:${port}${path}` };
  } finally {
    await cdp.detach();
  }
}

function waitForStop(signal) {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

async function releaseChrome(context, pid, profile) {
  if (context) {
    await closeChrome(context, pid);
  }
  if (profile) {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function closeChrome(context, pid) {
  const closed = await Promise.race([
    context.close().then(() => true, () => false),
    delay(1_500).then(() => false)
  ]);
  if (!closed && pid) {
    killTree(pid);
  }
}

function exitError(message, exitCode) {
  const error = new Error(message);
  error.exitCode = exitCode;
  return error;
}

function exitCodeOf(error) {
  if (error && typeof error === 'object' && 'exitCode' in error && typeof error.exitCode === 'number') {
    return error.exitCode;
  }

  return 1;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Asks the OS for a free loopback port. The caller must bind it before someone else does. */
function freePort() {
  const socket = createServer();
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const address = socket.address();
      socket.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        if (!address || typeof address === 'string') {
          reject(new Error('Could not allocate a loopback port.'));
          return;
        }

        resolve(address.port);
      });
    });
  });
}
