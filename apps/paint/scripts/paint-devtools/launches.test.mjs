import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { devtoolsCredentialDirectory } from './credential.mjs';
import { startPaintDevtoolsMcp } from './server.mjs';

test('an unsafe credential directory prevents an automatic launch', async t => {
  const connect = await isolateRegistry(t);
  await mkdir(devtoolsCredentialDirectory());
  await chmod(devtoolsCredentialDirectory(), 0o755);
  const client = await connect();
  assert.match((await client.call('paint_launch')).error, /credential directory.*group or others/);
});

test('two simultaneous MCP launches select their own Vite and a guest outlives its owner', {
  skip: process.env.PAINT_TEST_CHROME !== '1' && 'Set PAINT_TEST_CHROME=1 to run with WebGPU Chrome',
  timeout: 240_000
}, async t => {
  const connect = await isolateRegistry(t);
  const [a, b, guest] = await Promise.all([connect(), connect(), connect()]);
  let launchesReady = false;
  const pending = Promise.all([a.call('paint_launch'), b.call('paint_launch')]).then(reports => {
    launchesReady = true;
    return reports;
  });
  // Startup should yield to unrelated MCP requests on the same connection.
  assert.deepEqual(await a.request('ping', {}), {});
  assert.equal(launchesReady, false);
  const [first, second] = await pending;
  for (const result of [first, second]) {
    assert.ok(result.ready, JSON.stringify(result));
    assert.equal(result.cdpEndpoint, undefined);
    assert.equal(result.wsEndpoint, undefined);
  }

  assert.notEqual(first.url, second.url);
  assert.deepEqual((await a.call('paint_sessions')).map(tab => tab.sessionId), [first.sessionId]);
  assert.deepEqual((await b.call('paint_sessions')).map(tab => tab.sessionId), [second.sessionId]);
  assert.match((await guest.call('paint_sessions')).error, /paint_launch.*url/);
  const attached = await guest.call('paint_launch', { url: first.url, cdp: true });
  assert.ok(attached.ready, JSON.stringify(attached));
  assert.ok(attached.wsEndpoint);
  assert.equal(attached.vitePid, undefined);

  assert.equal((await a.call('paint_close', { launchId: first.launchId })).closed, true);
  assert.equal((await a.call('paint_close', { launchId: first.launchId })).alreadyExited, true);
  assert.deepEqual((await guest.call('paint_sessions')).map(tab => tab.sessionId), [attached.sessionId]);
  assert.equal((await guest.call('paint_state')).ready, true);

  process.kill(attached.pid, 'SIGKILL');
  await waitUntil(() => !isAlive(first.vitePid));
  assert.equal((await guest.call('paint_close', { launchId: attached.launchId })).alreadyExited, true);
  assert.equal((await b.call('paint_state')).ready, true);
  await b.call('paint_close', { launchId: second.launchId });

  const launching = guest.begin('tools/call', { name: 'paint_launch', arguments: {} });
  await waitUntil(() => existsSync(devtoolsCredentialDirectory()) &&
    readdirSync(devtoolsCredentialDirectory()).some(name => name.endsWith('.json')));
  guest.cancel(launching.id);
  await waitUntil(() => readdirSync(devtoolsCredentialDirectory()).length === 0);
  assert.deepEqual(await guest.request('ping', {}), {});
  assert.ok(guest.pending.has(launching.id), 'cancelled launches must not send a result');
});

async function isolateRegistry(t) {
  const original = process.env.TMPDIR;
  const temp = await mkdtemp(join(tmpdir(), 'paint-launch-test-'));
  process.env.TMPDIR = temp;
  const connections = [];
  t.after(async () => {
    await Promise.all(connections.map(client => client.end()));
    if (original === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = original;
    }
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  });
  return async () => {
    const client = await connect();
    connections.push(client);
    return client;
  };
}

/** Exercise JSON-RPC selection and lifetime across independent stdio connections. */
async function connect() {
  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map();
  let sequence = 0;
  const closed = new Promise(exit => startPaintDevtoolsMcp({
    input, output, exit, env: { PAINT_DEVTOOLS_TOKEN: 'irrelevant-to-discovery' }
  }));

  createInterface({ input: output }).on('line', line => {
    const { id, result, error } = JSON.parse(line);
    assert.equal(error, undefined);
    pending.get(id)(result);
    pending.delete(id);
  });

  function begin(method, params) {
    const id = ++sequence;
    const result = new Promise(resolve => pending.set(id, resolve));
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return { id, result };
  }
  const request = (method, params) => begin(method, params).result;

  await request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '0' }, capabilities: {} });
  return {
    request, begin, pending,
    cancel(requestId) {
      input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }) + '\n');
    },
    async call(name, args = {}) {
      const result = await request('tools/call', { name, arguments: args });
      return JSON.parse(result.content[0].text);
    },
    async end() {
      input.end();
      await closed;
    }
  };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') {
      throw error;
    }
    return false;
  }
}

async function waitUntil(check) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for Vite lifecycle change');
    await delay(50);
  }
}
