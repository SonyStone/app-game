/**
 * GPU-tier check for scripts/paint-session.mjs, run by the `session` step of
 * `pnpm verify:paint --tier gpu` (or `node --test tests/gpu/paint-session.test.mjs`
 * from apps/paint). It skips when Google Chrome is missing, or when Chrome has no
 * WebGPU adapter (the session exits with code 3). It is not part of `pnpm test`.
 */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/paint-session.mjs', import.meta.url));

const gpuTest = { timeout: 180_000, skip: chromeInstalled() ? false : 'Google Chrome is not installed' };

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`serves Paint in Chrome and stops Chrome and Vite on ${signal}`, gpuTest, async (t) => {
    const run = await launchSession(t);
    const session = await readReady(run, t);
    if (!session) {
      return;
    }

    assert.equal(session.ready, true);
    assert.match(session.url, /^http:\/\/127\.0\.0\.1:\d+\//);
    assert.match(session.cdpEndpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(session.wsEndpoint, /^ws:\/\//);
    assert.equal(typeof session.pid, 'number');
    assert.equal(typeof session.vitePid, 'number');
    assert.notEqual(session.pid, session.vitePid);
    assert.equal(typeof session.adapter.vendor, 'string');
    assert.ok(session.adapter.vendor.length > 0, 'adapter vendor is empty');
    assert.equal(typeof session.adapter.architecture, 'string');
    assert.equal(await listed(session.pid), true, 'Chrome was not running after the ready line');
    assert.equal(await listed(session.vitePid), true, 'Vite was not running after the ready line');

    const browser = await chromium.connectOverCDP(session.cdpEndpoint);
    try {
      const page = browser.contexts().flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(session.url.replace(/\/$/, '')));
      assert.ok(page, `no Paint page at ${session.url}`);
      const state = await page.evaluate(() => window.__paintDebug.getState());
      assert.equal(state.ready, true);
      assert.equal(typeof state.canvas.width, 'number');
      assert.ok(state.canvas.width > 0);
    } finally {
      await browser.close();
    }

    assert.equal(await listed(session.pid), true, 'disconnecting CDP closed Chrome');
    assert.equal(await listed(session.vitePid), true, 'disconnecting CDP closed Vite');
    const started = await family(run.child.pid);
    run.child.kill(signal);
    const outcome = await waitForExit(run.child, 20_000);
    assert.equal(outcome.code, 0, run.stderr());
    await run.closed;
    const [line, ...trailing] = run.stdout().split('\n');
    assert.deepEqual(trailing, [''], 'expected exactly one newline-terminated stdout line');
    assert.deepEqual(JSON.parse(line), session);
    await assertProfileRemoved(run);
    for (const pid of started) {
      assert.equal(await gone(pid), true, `process ${pid} is still running`);
    }
  });
}

test('releases the Vite port when the session is killed', gpuTest, async (t) => {
  const run = await launchSession(t);
  const session = await readReady(run, t);
  if (!session) {
    return;
  }

  const { hostname, port } = new URL(session.url);
  assert.equal(await listening(hostname, Number(port)), true);
  run.child.kill('SIGKILL');
  assert.equal((await waitForExit(run.child, 5_000)).signal, 'SIGKILL');
  assert.equal(await gone(session.vitePid), true, 'Vite survived the session');
  assert.equal(await listening(hostname, Number(port)), false);
  assert.equal(await gone(session.pid), true, 'Chrome survived the session');
  await assertProfileRemoved(run);
});

test('MCP closes owned launches on request and EOF, including a wedged Chrome attached to another server', gpuTest, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'paint-mcp-launch-test-'));
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.end()));
    await rm(temp, { recursive: true, force: true });
  });
  const owner = await startMcp(clients, temp);
  const created = await owner.call('paint_launch');
  if (created.error?.includes('did not return a WebGPU adapter')) {
    t.skip(created.error);
    return;
  }

  assert.ok(created.ready, JSON.stringify(created));
  assert.notEqual(created.sessionId, created.launchId);
  const guest = await startMcp(clients, temp);
  const attached = await guest.call('paint_launch', { path: '/?paintThread=main' });
  assert.ok(attached.ready, JSON.stringify(attached));
  assert.equal(attached.vitePid, undefined);
  assert.equal(new URL(attached.url).origin, new URL(created.url).origin);
  assert.notEqual(attached.sessionId, created.sessionId);
  assert.match((await guest.call('paint_close', { launchId: created.launchId })).error, /Unknown owned/);
  assert.match((await owner.call('paint_close', { launchId: created.sessionId })).error, /Unknown owned/);
  const tabs = await guest.call('paint_sessions');
  assert.deepEqual(tabs.map(tab => tab.sessionId).sort(), [created.sessionId, attached.sessionId].sort());

  process.kill(attached.pid, 'SIGSTOP');
  assert.equal((await guest.call('paint_close', { launchId: attached.launchId })).closed, true);
  assert.equal(await gone(attached.pid), true);
  assert.equal(await listed(created.vitePid), true);
  assert.equal(await listed(created.pid), true);
  await owner.end();
  assert.equal(await gone(created.pid), true);
  assert.equal(await gone(created.vitePid), true);
  await assertProfileRemoved({ temp });
});

/** Exercises the same JSON lines and EOF a real MCP client sends. */
async function startMcp(clients, temp) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/paint-devtools-mcp.mjs', import.meta.url))], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, TMPDIR: temp, PAINT_DEVTOOLS_URL: '', PAINT_DEVTOOLS_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  const end = async () => {
    child.stdin.end();
    await closed;
  };
  clients.push({ end });
  let id = 0;
  const request = async (method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const { value, done } = await lines.next();
    assert.equal(done, false, 'unexpected MCP exit');
    const reply = JSON.parse(value);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    return reply.result;
  };
  await request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '0' }, capabilities: {} });
  return {
    end,
    async call(name, args = {}) {
      const result = await request('tools/call', { name, arguments: args });
      return JSON.parse(result.content[0].text);
    }
  };
}

test('reports unavailable adapters and startup errors before waiting for readiness', gpuTest, async (t) => {
  const pages = {
    '/adapter': "Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => null } }); throw Error('renderer failed')",
    '/pageerror': "throw Error('startup page error')",
    '/trace': "window.__paintDebug = { getState: () => ({ ready: false, recentErrors: [{ message: 'startup trace error' }] }) }"
  };
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<script>${pages[request.url] ?? ''}</script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  for (const [path, code, message] of [
    ['/adapter', 3, /did not return a WebGPU adapter/],
    ['/pageerror', 1, /Paint startup failed: startup page error/],
    ['/trace', 1, /Paint startup failed: startup trace error/]
  ]) {
    const run = await launchSession(t, ['--url', `http://127.0.0.1:${server.address().port}${path}`]);
    const outcome = await waitForExit(run.child, 15_000);
    await run.closed;
    if (outcome.code === 3 && path !== '/adapter') {
      t.skip(run.stderr());
      return;
    }

    assert.equal(outcome.code, code, run.stderr());
    assert.match(run.stderr(), message);
    assert.equal(run.stdout(), '');
    await assertProfileRemoved(run);
  }
});

test('handles SIGHUP during navigation', gpuTest, async (t) => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const navigating = once(server, 'request', { signal: AbortSignal.timeout(15_000) });
  const run = await launchSession(t, ['--url', `http://127.0.0.1:${server.address().port}/`]);
  await navigating;
  run.child.kill('SIGHUP');
  assert.equal((await waitForExit(run.child, 8_000)).code, 0, run.stderr());
  await assertProfileRemoved(run);
});

/** A private temp directory lets the test inspect cleanup and reclaim files after SIGKILL. */
async function launchSession(t, args = []) {
  const temp = await mkdtemp(join(tmpdir(), 'paint-session-test-'));
  const child = spawn(process.execPath, [script, ...args], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TMPDIR: temp }
  });
  const closed = once(child, 'close');
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child, 5_000);
    }

    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  });
  return { child, closed, temp, stdout: () => stdout, stderr: () => stderr };
}

async function assertProfileRemoved(run) {
  const profiles = (await readdir(run.temp)).filter((name) => name.startsWith('paint-session-chrome-'));
  assert.deepEqual(profiles, []);
}

async function readReady(run, t) {
  const signal = AbortSignal.timeout(120_000);
  while (!run.stdout().includes('\n')) {
    if (run.child.exitCode !== null || run.child.signalCode !== null) {
      if (run.child.exitCode === 3) {
        t.skip(run.stderr().trim());
        return;
      }

      throw new Error(`paint-session exited before readiness.\n${run.stderr()}`);
    }

    await Promise.race([once(run.child.stdout, 'data', { signal }), run.closed]);
  }

  return JSON.parse(run.stdout().split('\n')[0]);
}

function listening(host, port) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (error) => {
      if (error.code === 'ECONNREFUSED') {
        resolve(false);
      } else {
        reject(error);
      }
    });
  });
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('paint-session did not exit')), timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function family(root) {
  return new Promise((resolve, reject) => {
    execFile('ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }

      const children = new Map();
      for (const line of stdout.split('\n')) {
        const [pid, parent] = line.trim().split(/\s+/).map(Number);
        if (!pid || !parent) {
          continue;
        }

        const list = children.get(parent) ?? [];
        list.push(pid);
        children.set(parent, list);
      }

      const tree = [root];
      for (const parent of tree) {
        tree.push(...(children.get(parent) ?? []));
      }

      resolve(tree);
    });
  });
}

function listed(pid) {
  return new Promise((resolve) => {
    execFile('ps', ['-p', String(pid), '-o', 'pid='], { encoding: 'utf8' }, (error, stdout) => {
      if (error) {
        resolve(false);
        return;
      }

      resolve(stdout.trim() === String(pid));
    });
  });
}

async function gone(pid) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (!(await listed(pid))) {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return false;
}

function chromeInstalled() {
  if (process.platform === 'darwin') {
    return existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  }

  if (process.platform === 'linux') {
    return existsSync('/opt/google/chrome/chrome');
  }

  const programFiles = process.env.PROGRAMFILES ?? 'C:\\Program Files';
  const local = process.env.LOCALAPPDATA;
  return [
    join(programFiles, 'Google/Chrome/Application/chrome.exe'),
    local ? join(local, 'Google/Chrome/Application/chrome.exe') : ''
  ].some((path) => path && existsSync(path));
}
