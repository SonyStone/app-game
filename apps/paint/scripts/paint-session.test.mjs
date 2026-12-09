/**
 * GPU-tier check for paint-session.mjs.
 *
 * The fast `node --test scripts/*.test.mjs` step skips this when Google Chrome
 * is missing. A machine with Chrome but no WebGPU adapter exits the session
 * with code 3 and this test skips. On this Mac both are present, so the test runs.
 *
 *   node --test scripts/paint-session.test.mjs
 *
 * To park it on the gpu tier of `pnpm verify:paint`, add a gpu step that runs
 * that command and drop this file from the fast `scripts/*.test.mjs` glob.
 * It is intentionally not part of `pnpm test`.
 */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./paint-session.mjs', import.meta.url));

test('serves Paint in Chrome and stops Chrome and Vite on SIGINT', {
  timeout: 180_000,
  skip: chromeInstalled() ? false : 'Google Chrome is not installed'
}, async (t) => {
  const child = spawn(process.execPath, [script], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  try {
    const ready = await readReady(child, () => stderr);
    if (ready.exitCode === 3) {
      t.skip(ready.stderr.trim() || 'WebGPU adapter is unavailable');
      return;
    }

    const session = ready.session;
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
    const started = [...await family(session.pid), ...await family(session.vitePid)];
    child.kill('SIGINT');
    const outcome = await waitForExit(child, 20_000);
    assert.equal(outcome.code, 0, stderr);
    for (const pid of started) {
      assert.equal(await gone(pid), true, `process ${pid} is still running`);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child, 5_000).catch(() => undefined);
    }
  }
});

function readReady(child, stderr) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }

      settled = true;
      reject(new Error(`paint-session did not print a ready line.\n${stderr()}`));
    }, 120_000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }

        let session;
        try {
          session = JSON.parse(line);
        } catch {
          continue;
        }

        if (session?.ready !== true) {
          continue;
        }

        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(timer);
        resolve({ session });
      }
    });
    child.once('exit', (code) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      if (code === 3) {
        resolve({ exitCode: 3, stderr: stderr() });
        return;
      }

      reject(new Error(`paint-session exited ${code} before it was ready.\n${stderr()}`));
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
