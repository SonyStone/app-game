import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { writeDevtoolsCredential } from './credential.mjs';
import { createBridgeDiscovery } from './discovery.mjs';

test('discovers live instances in the current checkout after starts, ambiguity and restarts', async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'paint-discovery-')));
  const directory = join(temp, 'registry');
  const roots = ['a', 'b'].map(name => {
    const root = join(temp, name);
    mkdirSync(join(root, 'apps/paint'), { recursive: true });
    writeFileSync(join(root, '.git'), 'gitdir: ../linked-worktree');
    return root;
  });
  const warnings = [];
  const discovery = createBridgeDiscovery({ cwd: join(roots[0], 'apps/paint'), directory, warn: message => warnings.push(message) });
  const servers = [];
  t.after(async () => {
    discovery.close();
    for (const server of servers) {
      for (const socket of server.clients) {
        socket.terminate();
      }
      await new Promise(resolve => server.close(resolve));
    }
    rmSync(temp, { recursive: true, force: true });
  });

  async function serve(root, instance) {
    const server = new WebSocketServer({
      port: 0, host: '127.0.0.1',
      verifyClient: ({ req }) => req.headers['sec-websocket-protocol'].split(/,\s*/).includes('paint-devtools-instance.' + instance)
    });
    servers.push(server);
    await once(server, 'listening');
    const port = server.address().port;
    const credential = { url: 'http://127.0.0.1:' + port, pid: process.pid, token: 'abc', instance, worktreeRoot: root };
    writeDevtoolsCredential(port, credential, directory);
    return { port, credential };
  }

  assert.equal(await discovery.find(), undefined);
  await serve(roots[1], 'neighbor');
  const first = await serve(roots[0], 'first');
  writeFileSync(join(directory, '1.json'), 'malformed', { mode: 0o600 });
  assert.equal((await discovery.find()).url, first.credential.url);
  assert.match(warnings[0], /1\.json.*not valid JSON/);
  const second = await serve(roots[0], 'second');
  await assert.rejects(discovery.find(), error => error.message.includes('--url') &&
    [first, second].every(({ credential }) => error.message.includes(credential.url)));
  assert.equal((await discovery.find({ preferred: 'first' })).instance, 'first');
  assert.equal((await discovery.find({ url: second.credential.url.replace('127.0.0.1', 'localhost') })).instance, 'second');
  await assert.rejects(discovery.find({ url: 'http://localhost:1' }), /No live Paint/);
  writeDevtoolsCredential(first.port, { ...first.credential, instance: 'stale' }, directory);
  assert.equal((await discovery.find()).url, second.credential.url);
  writeDevtoolsCredential(second.port, { ...second.credential, pid: 2147483647 }, directory);
  assert.equal(await discovery.find(), undefined);
  writeDevtoolsCredential(first.port, first.credential, directory);
  assert.equal((await discovery.find()).url, first.credential.url);
});
