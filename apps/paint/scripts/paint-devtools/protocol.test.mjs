import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createPaintBridge, devServerUnreachable, noPaintTab } from './bridgeClient.mjs';
import { createFrameDecoder, encodeFrame } from './frames.mjs';
import { createMcpSession } from './protocol.mjs';
import { readDevtoolsUrl, startPaintDevtoolsMcp } from './server.mjs';

test('initialize, tools/list, and ping', async () => {
  const session = createMcpSession({ async invoke() { return null; } });
  const early = await session.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(early.error.code, -32600);

  const initialized = await session.handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '0' } }
  });
  assert.equal(initialized.result.protocolVersion, '2025-03-26');
  assert.equal(initialized.result.capabilities.tools.listChanged, false);
  assert.deepEqual(initialized.result.serverInfo, { name: 'paint-devtools', version: '0.0.0' });
  assert.equal(await session.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual(await session.handle({ jsonrpc: '2.0', id: 3, method: 'ping' }), {
    jsonrpc: '2.0', id: 3, result: {}
  });

  const listed = await session.handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  const names = listed.result.tools.map((tool) => tool.name);
  assert.deepEqual(names, [
    'paint_state',
    'paint_list_operators',
    'paint_dispatch',
    'paint_wait_settled',
    'paint_document_hash',
    'paint_read_pixels',
    'paint_synth_stroke',
    'paint_inspect_pixel',
    'paint_trace',
    'paint_replay'
  ]);

  for (const tool of listed.result.tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.inputSchema && typeof tool.inputSchema === 'object');
    assert.equal(tool.inputSchema.$schema, undefined);
  }

  const dispatch = listed.result.tools.find((tool) => tool.name === 'paint_dispatch');
  assert.equal(dispatch.inputSchema.type, 'object');
  assert.equal(dispatch.inputSchema.additionalProperties, false);
  assert.deepEqual(dispatch.inputSchema.required, ['id']);
  const pixels = listed.result.tools.find((tool) => tool.name === 'paint_read_pixels');
  assert.match(JSON.stringify(pixels.inputSchema), /presented/);
  assert.match(JSON.stringify(pixels.inputSchema), /layerId/);
});

test('argument errors, unknown tools, and unknown methods do not call the editor', async () => {
  const seen = [];
  const session = createMcpSession({
    async invoke(method, args) {
      seen.push({ method, args });
      return { method, args };
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

  const missing = await session.handle({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'paint_dispatch', arguments: {} }
  });
  assert.equal(missing.error.code, -32602);
  assert.match(missing.error.message, /id/);

  const layer = await session.handle({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'paint_read_pixels', arguments: { source: 'layer' } }
  });
  assert.equal(layer.error.code, -32602);
  assert.match(layer.error.message, /layerId/);

  const unknownTool = await session.handle({
    jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'paint_missing', arguments: {} }
  });
  assert.equal(unknownTool.error.code, -32602);
  assert.match(unknownTool.error.message, /Unknown tool: paint_missing/);

  const unknownMethod = await session.handle({ jsonrpc: '2.0', id: 5, method: 'resources/list' });
  assert.equal(unknownMethod.error.code, -32601);

  const badRpc = await session.handle({ id: 6, method: 'ping' });
  assert.equal(badRpc.error.code, -32600);
  assert.deepEqual(seen, []);

  const called = await session.handle({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'paint_dispatch', arguments: { id: 'history.undo' } }
  });
  assert.equal(called.result.isError, undefined);
  assert.deepEqual(JSON.parse(called.result.content[0].text), {
    method: 'dispatch', args: ['history.undo']
  });
  assert.deepEqual(seen, [{ method: 'dispatch', args: ['history.undo'] }]);
});

test('tool failures are isError results and recordings keep unknown fields', async () => {
  const session = createMcpSession({
    async invoke(method, args) {
      if (method === 'replayRecording') {
        return args[0];
      }

      throw new Error('Paint dev server not reachable at http://127.0.0.1:3030; start it with pnpm --filter @app-game/paint dev');
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  const failed = await session.handle({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'paint_state', arguments: {} }
  });
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /Paint dev server not reachable/);

  const replayed = await session.handle({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: {
      name: 'paint_replay',
      arguments: { recording: { version: 1, id: 'rec', events: [], note: 'kept' } }
    }
  });
  assert.equal(JSON.parse(replayed.result.content[0].text).note, 'kept');
});

test('newline and Content-Length frames round-trip, including parse errors', async () => {
  const decoder = createFrameDecoder();
  assert.deepEqual(decoder.push('{"a":1}'), []);
  assert.deepEqual(decoder.push('\n{"b":2}\n'), [
    { framing: 'ndjson', text: '{"a":1}' },
    { framing: 'ndjson', text: '{"b":2}' }
  ]);
  assert.deepEqual(decoder.push('COOKIES\n'), [{ framing: 'ndjson', text: 'COOKIES' }]);

  const body = '{"jsonrpc":"2.0","id":1,"method":"ping"}';
  const encoded = encodeFrame(JSON.parse(body), 'content-length');
  const split = Math.floor(encoded.length / 2);
  const content = createFrameDecoder();
  assert.deepEqual(content.push(encoded.slice(0, split)), []);
  const [frame] = content.push(encoded.slice(split));
  assert.equal(frame.framing, 'content-length');
  assert.equal(frame.text, body);

  const input = new PassThrough();
  const output = new PassThrough();
  const error = new PassThrough();
  startPaintDevtoolsMcp({
    input,
    output,
    error,
    createBridge() {
      return { async call() { throw new Error('unreachable in this test'); } };
    }
  });
  const frames = readFrames(output, 3);
  input.write('not json\n');
  input.write(encodeFrame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, 'ndjson'));
  input.write(encodeFrame({ jsonrpc: '2.0', id: 2, method: 'ping' }, 'content-length'));
  const [bad, ready, pong] = await frames;
  input.destroy();
  output.destroy();
  error.destroy();
  assert.equal(JSON.parse(bad.text).error.code, -32700);
  assert.equal(bad.framing, 'ndjson');
  assert.equal(JSON.parse(ready.text).result.serverInfo.name, 'paint-devtools');
  assert.equal(pong.framing, 'content-length');
  assert.deepEqual(JSON.parse(pong.text).result, {});
});

test('reads the dev server URL and reports when it cannot be opened', async () => {
  assert.equal(readDevtoolsUrl([], {}), 'http://127.0.0.1:3030');
  assert.equal(readDevtoolsUrl(['--url', 'http://127.0.0.1:9/'], {}), 'http://127.0.0.1:9');
  assert.equal(readDevtoolsUrl(['--url', 'http://127.0.0.1:9'], { PAINT_DEVTOOLS_URL: 'http://localhost:8' }), 'http://127.0.0.1:9');
  assert.throws(() => readDevtoolsUrl(['--url'], {}), /--url/);
  assert.equal(devServerUnreachable('http://127.0.0.1:3030'),
    'Paint dev server not reachable at http://127.0.0.1:3030; start it with pnpm --filter @app-game/paint dev');
  assert.equal(noPaintTab('http://127.0.0.1:3030'),
    'No Paint browser tab connected; open http://127.0.0.1:3030 in a browser');

  const failing = createPaintBridge({
    url: 'http://127.0.0.1:9',
    openTimeoutMs: 50,
    WebSocket: class extends EventTarget {
      static OPEN = 1;
      constructor() {
        super();
        queueMicrotask(() => {
          this.dispatchEvent(new Event('error'));
          this.dispatchEvent(new Event('close'));
        });
      }
      send() {}
      close() {}
    }
  });
  await assert.rejects(failing.call('getState'), (error) => {
    assert.equal(error.message, devServerUnreachable('http://127.0.0.1:9'));
    return true;
  });
});

test('maps a missing tab to the browser message and returns a call result', async () => {
  const bridge = createPaintBridge({ url: 'http://127.0.0.1:3030', WebSocket: scriptedSocket() });
  await assert.rejects(bridge.call('getState', []), (error) => {
    assert.equal(error.message, noPaintTab('http://127.0.0.1:3030'));
    return true;
  });

  const again = createPaintBridge({ url: 'http://127.0.0.1:3030', WebSocket: scriptedSocket({ ok: true, result: { revision: 2 } }) });
  assert.deepEqual(await again.call('getState'), { revision: 2 });
  again.close();
});

function scriptedSocket(result) {
  return class extends EventTarget {
    static OPEN = 1;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      queueMicrotask(() => {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      });
    }
    send(data) {
      const message = JSON.parse(data);
      if (message.type !== 'client.call') {
        return;
      }
      queueMicrotask(() => {
        const payload = result
          ? { type: 'bridge.result', id: message.id, ok: true, result: result.result }
          : { type: 'bridge.result', id: message.id, ok: false, code: 'no-tab', error: 'none' };
        this.dispatchEvent(new FrameEvent(JSON.stringify(payload)));
      });
    }
    close() {
      this.readyState = 3;
    }
  };
}

class FrameEvent extends Event {
  constructor(data) {
    super('message');
    this.data = data;
  }
}

function readFrames(output, count) {
  const decoder = createFrameDecoder();
  const frames = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Expected ${count} frames, got ${frames.length}.`)), 2_000);
    output.on('data', (chunk) => {
      frames.push(...decoder.push(chunk));
      if (frames.length >= count) {
        clearTimeout(timer);
        output.removeAllListeners('data');
        resolve(frames.slice(0, count));
      }
    });
  });
}
