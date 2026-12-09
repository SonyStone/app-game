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
 * `{ url, cdpEndpoint, wsEndpoint, pid, vitePid, adapter, ready }`.
 * `pid` is Chrome. `vitePid` is the Vite child and is omitted with `--url`. `adapter` is
 * `{ vendor, architecture }` from `navigator.gpu.requestAdapter()`. `ready`
 * is true only after `window.__paintDebug.getState().ready`.
 *
 * Attach from Playwright. `browser.close()` disconnects and leaves Chrome up.
 * This process removes its Chrome profile and closes its Vite server on shutdown.
 *
 *   import { chromium } from '@playwright/test';
 *   const browser = await chromium.connectOverCDP(session.cdpEndpoint);
 *   const page = browser.contexts()[0].pages()[0];
 *   await page.evaluate(() => window.__paintDebug.getState());
 *   await browser.close();
 *
 * `wsEndpoint` is Chrome's `webSocketDebuggerUrl`. A DevTools client can use
 * `cdpEndpoint` (`http://127.0.0.1:<port>`) with `connectOverCDP` or its own
 * DevTools websocket.
 *
 * Exit 0 after a signal or a clean stop. Exit 3 when Chrome has no WebGPU
 * adapter, after the processes started here are closed. Any other failure
 * exits 1.
 */
import { chromium } from '@playwright/test';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const paintRoot = fileURLToPath(new URL('../', import.meta.url));
const children = {
  host: undefined,
  hostClosed: undefined,
  context: undefined,
  chromePid: undefined
};

if (process.send && process.argv[2] === '--session-host') {
  await hostUntilDisconnect(process.argv[3] !== '--profile-only');
} else {
  await main();
}

async function main() {
  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort());
  process.on('SIGTERM', () => stop.abort());
  process.on('SIGHUP', () => stop.abort());
  let code = 0;
  try {
    await run(parseOptions(process.argv.slice(2)), stop.signal);
  } catch (error) {
    if (!stop.signal.aborted) {
      code = exitCodeOf(error);
      console.error(error instanceof Error ? error.message : error);
    }
  } finally {
    await stopChildren();
  }

  process.exit(code);
}

async function run(options, signal) {
  const stopped = waitForStop(signal);
  const resources = await Promise.race([startHost(options.url), stopped]);
  if (signal.aborted) {
    return;
  }

  const origin = options.url ?? resources.origin;
  const url = options.path ? new URL(options.path, origin).href : origin;
  const cdpPort = await freePort();
  children.context = await chromium.launchPersistentContext(resources.profile, {
    channel: 'chrome',
    headless: !options.headed,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    timeout: 45_000,
    args: [
      `--remote-debugging-port=${cdpPort}`,
      '--enable-unsafe-webgpu',
      ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])
    ]
  });
  if (signal.aborted) {
    return;
  }

  const cdp = await waitForCdp(cdpPort, signal);
  if (!cdp) {
    return;
  }

  children.chromePid = await chromePid(cdpPort);
  const page = children.context.pages()[0] ?? await children.context.newPage();
  const adapter = await Promise.race([openEditor(page, url), stopped]);
  if (signal.aborted) {
    return;
  }

  const report = {
    url,
    cdpEndpoint: cdp.cdpEndpoint,
    wsEndpoint: cdp.wsEndpoint,
    pid: children.chromePid,
    ...(!options.url ? { vitePid: children.host.pid } : {}),
    adapter,
    ready: true
  };
  process.stdout.write(`${JSON.stringify(report)}\n`);
  await stopped;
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
      headed: { type: 'boolean', default: false }
    }
  });
  if (values.url && !/^https?:\/\//.test(values.url)) {
    throw exitError('--url must start with http:// or https://.', 1);
  }

  return values;
}

async function startHost(externalUrl) {
  const args = externalUrl ? ['--session-host', '--profile-only'] : ['--session-host'];
  const host = fork(fileURLToPath(import.meta.url), args, {
    cwd: paintRoot,
    // Deliver terminal signals to the session. Vite installs its own SIGTERM exit handler.
    detached: true,
    stdio: ['ignore', 2, 2, 'ipc']
  });
  children.host = host;
  children.hostClosed = once(host, 'exit');
  const [resources] = await Promise.race([
    once(host, 'message'),
    children.hostClosed.then(([code, signal]) => {
      throw new Error(`Session host exited during startup (${signal ?? code}).`);
    })
  ]);
  return resources;
}

/** Owns the profile and optional Vite server. IPC disconnect also fires when the session is killed. */
async function hostUntilDisconnect(servePaint) {
  const disconnected = once(process, 'disconnect');
  const profile = await mkdtemp(join(tmpdir(), 'paint-session-chrome-'));
  let server;
  try {
    if (servePaint) {
      const { createServer } = await import('vite');
      server = await createServer({
        root: paintRoot,
        server: { host: '127.0.0.1', port: await freePort(), strictPort: true }
      });
      await server.listen();
    }

    if (process.connected) {
      await new Promise((resolve, reject) => {
        process.send({ profile, origin: server?.resolvedUrls.local[0] }, (error) => error ? reject(error) : resolve());
      });
      await disconnected;
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    await Promise.race([server?.close(), delay(3_000)]);
  }
  process.exit(0);
}

async function waitForCdp(port, signal) {
  const cdpEndpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  let lastError = `Chrome did not open ${cdpEndpoint}.`;
  while (Date.now() < deadline) {
    if (signal.aborted) {
      return undefined;
    }

    try {
      const response = await fetch(`${cdpEndpoint}/json/version`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        const body = await response.json();
        if (typeof body.webSocketDebuggerUrl === 'string') {
          return { cdpEndpoint, wsEndpoint: body.webSocketDebuggerUrl };
        }

        lastError = 'Chrome DevTools version payload has no webSocketDebuggerUrl.';
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    await delay(200);
  }

  throw exitError(lastError, 1);
}

function waitForStop(signal) {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

async function stopChildren() {
  try {
    if (children.context) {
      await closeChrome(children.context);
    }
  } finally {
    if (children.host?.connected) {
      children.host.disconnect();
    }
    await children.hostClosed;
  }
}

async function closeChrome(context) {
  const pid = children.chromePid;
  const tree = pid ? await processTree(pid).catch(() => [pid]) : [];
  await Promise.race([context.close().catch(() => undefined), delay(5_000)]);
  signalTree(tree, 'SIGKILL');
}

async function processTree(root) {
  const { stdout } = await exec('ps', ['-ax', '-o', 'pid=,ppid=']);
  const childrenByParent = new Map();
  for (const line of stdout.split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (!pid || !parent) {
      continue;
    }

    const list = childrenByParent.get(parent) ?? [];
    list.push(pid);
    childrenByParent.set(parent, list);
  }

  const tree = [root];
  for (const parent of tree) {
    tree.push(...(childrenByParent.get(parent) ?? []));
  }

  return tree;
}

function signalTree(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        throw error;
      }
    }
  }
}

async function chromePid(port) {
  try {
    const { stdout } = await exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
    const pid = Number(stdout.trim().split('\n').find(Boolean));
    if (pid) {
      return pid;
    }
  } catch {
    // lsof is missing or the port is not in the listen table yet.
  }

  const { stdout } = await exec('ps', ['-axww', '-o', 'pid=,command=']);
  const needle = `--remote-debugging-port=${port}`;
  for (const line of stdout.split('\n')) {
    if (!line.includes(needle) || line.includes('--type=')) {
      continue;
    }

    const pid = Number(line.trim().split(/\s+/)[0]);
    if (pid) {
      return pid;
    }
  }

  throw exitError(`Could not find the Chrome process listening on port ${port}.`, 1);
}

function exec(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }

      resolve({ stdout, stderr });
    });
  });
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
