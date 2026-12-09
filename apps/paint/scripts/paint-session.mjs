/**
 * Opens a Paint tab in Chrome with WebGPU, prints one JSON line, and holds
 * the processes until SIGINT or SIGTERM.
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
 * `pid` is Chrome. `vitePid` is omitted when `--url` is used. `adapter` is
 * `{ vendor, architecture }` from `navigator.gpu.requestAdapter()`. `ready`
 * is true only after `window.__paintDebug.getState().ready`.
 *
 * Attach from Playwright. `browser.close()` disconnects and leaves Chrome up.
 * This process closes Chrome and Vite on SIGINT or SIGTERM.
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
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const paintRoot = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const viteBin = join(dirname(require.resolve('vite/package.json')), 'bin/vite.js');

const children = {
  vite: undefined,
  browser: undefined,
  chromePid: undefined
};

await main();

async function main() {
  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort());
  process.on('SIGTERM', () => stop.abort());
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
  const origin = options.url ?? await startVite(signal);
  if (signal.aborted) {
    return;
  }

  const url = options.path ? new URL(options.path, origin).href : origin;
  const cdpPort = await freePort();
  children.browser = await chromium.launch({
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

  const page = await children.browser.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  if (signal.aborted) {
    return;
  }

  await page.waitForFunction(() => window.__paintDebug?.getState?.().ready === true, undefined, { timeout: 60_000 });
  const adapter = await page.evaluate(async () => {
    const gpu = navigator.gpu;
    if (!gpu) {
      return null;
    }

    const current = await gpu.requestAdapter();
    if (!current) {
      return null;
    }

    return {
      vendor: current.info?.vendor ?? '',
      architecture: current.info?.architecture ?? ''
    };
  });
  if (!adapter) {
    throw exitError('Chrome did not return a WebGPU adapter.', 3);
  }

  const pid = await chromePid(cdpPort);
  children.chromePid = pid;

  const report = {
    url,
    cdpEndpoint: cdp.cdpEndpoint,
    wsEndpoint: cdp.wsEndpoint,
    pid,
    ...(children.vite?.pid ? { vitePid: children.vite.pid } : {}),
    adapter,
    ready: true
  };
  process.stdout.write(`${JSON.stringify(report)}\n`);
  await waitForStop(signal);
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

async function startVite(signal) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}/`;
  const vite = spawn(process.execPath, [
    viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'
  ], {
    cwd: paintRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  });
  children.vite = vite;
  const tail = collectTail(vite.stdout, vite.stderr);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (signal.aborted) {
      return origin;
    }

    if (vite.exitCode !== null) {
      throw exitError(`Vite exited ${vite.exitCode}.\n${tail()}`, 1);
    }

    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        return origin;
      }
    } catch {
      // The server is still booting.
    }

    await delay(200);
  }

  throw exitError(`Vite did not serve ${origin}.\n${tail()}`, 1);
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
  const browser = children.browser;
  const vite = children.vite;
  children.browser = undefined;
  children.vite = undefined;
  await Promise.allSettled([
    browser ? closeBrowser(browser) : Promise.resolve(),
    vite ? stopProcess(vite) : Promise.resolve()
  ]);
}

async function closeBrowser(browser) {
  const pid = children.chromePid;
  const tree = pid ? await processTree(pid).catch(() => [pid]) : [];
  await Promise.race([
    browser.close().catch(() => undefined),
    delay(5_000)
  ]);
  signalTree(tree, 'SIGKILL');
}

function stopProcess(child) {
  const pid = child.pid;
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode) {
      resolve();
      return;
    }

    const timer = setTimeout(() => {
      if (pid) {
        signalTree([pid], 'SIGKILL');
      }
      resolve();
    }, 3_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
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

function collectTail(...streams) {
  let tail = '';
  for (const stream of streams) {
    stream?.on('data', (chunk) => {
      tail = `${tail}${chunk}`.slice(-8_000);
    });
  }

  return () => tail;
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
