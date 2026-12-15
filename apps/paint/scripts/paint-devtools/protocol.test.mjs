import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createPaintBridge, DevtoolsBridgeError, devServerUnreachable, noPaintTab } from './bridgeClient.mjs';
import { devtoolsCredentialPath, readDevtoolsToken, removeDevtoolsCredential, writeDevtoolsCredential } from './credential.mjs';
import { createFrameDecoder, encodeFrame } from './frames.mjs';
import {
  bridgeClientGraceMs,
  clientTimerDelay,
  devtoolsClientProtocolPrefix,
  devtoolsInstanceProtocolPrefix,
  maxBridgeTimeoutMs,
  maxEditorTimeoutMs,
  maxPayloadBytes,
  maxTimerDelayMs,
  toolGraceMs
} from './limits.mjs';
import { createMcpSession, supportedProtocolVersions } from './protocol.mjs';
import { readDevtoolsUrl, startPaintDevtoolsMcp } from './server.mjs';

test('initialize, tools/list, and ping', async () => {
  const session = createMcpSession({ async invoke() { return null; } });
  const early = await session.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(early.error.code, -32600);

  const initialized = await session.handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } }
  });
  assert.equal(initialized.result.protocolVersion, '2025-06-18');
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
    'paint_properties',
    'paint_set_property',
    'paint_dispatch',
    'paint_wait_settled',
    'paint_document_hash',
    'paint_read_pixels',
    'paint_synth_stroke',
    'paint_pen_library',
    'paint_pen_generate',
    'paint_pen_replay',
    'paint_brush_benchmark',
    'paint_stroke_compare',
    'paint_inspect_pixel',
    'paint_trace',
    'paint_replay',
    'paint_launch',
    'paint_close',
    'paint_sessions',
    'paint_telemetry',
    'paint_layer_tile_hashes',
    'paint_read_composed',
    'paint_last_receipt',
    'paint_inject_fault',
    'paint_start_intents',
    'paint_export_intents',
    'paint_export_file',
    'paint_load_file',
    'paint_execution_mode',
    'paint_screenshot',
    'paint_visual_diff',
    'paint_render_graph',
    'paint_ui_state',
    'paint_ui_hit_test',
    'paint_ui_act'
  ]);

  for (const tool of listed.result.tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.inputSchema && typeof tool.inputSchema === 'object');
    assert.equal(tool.inputSchema.$schema, undefined);
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    const local = ['paint_launch', 'paint_close', 'paint_pen_library', 'paint_pen_generate'].includes(tool.name);
    assert.equal(tool.inputSchema.properties.sessionId?.type, local ? undefined : 'string', tool.name);
    for (const keyword of ['oneOf', 'anyOf', 'allOf']) {
      assert.ok(!Object.hasOwn(tool.inputSchema, keyword), `${tool.name}: top-level ${keyword}`);
    }
  }

  const act = listed.result.tools.find((tool) => tool.name === 'paint_ui_act');
  assert.match(act.description, /invoke/);
  assert.match(act.inputSchema.properties.action.description, /"args":\["parts"\]/);
  const dispatch = listed.result.tools.find((tool) => tool.name === 'paint_dispatch');
  assert.equal(dispatch.inputSchema.type, 'object');
  assert.equal(dispatch.inputSchema.additionalProperties, false);
  assert.deepEqual(dispatch.inputSchema.required, ['id']);
  const setProperty = listed.result.tools.find((tool) => tool.name === 'paint_set_property');
  assert.deepEqual(setProperty.inputSchema.required, ['value']);
  const pixels = listed.result.tools.find((tool) => tool.name === 'paint_read_pixels');
  assert.match(JSON.stringify(pixels.inputSchema), /presented/);
  assert.match(JSON.stringify(pixels.inputSchema), /layerId/);
});

test('routes supported queries and faults to the selected tab and validates capture arguments', async () => {
  const session = createMcpSession({
    async invoke(method, args, timeoutMs, sessionId) {
      return { method, args, timeoutMs, sessionId };
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2024-11-05') });
  const call = (name, args = {}) => session.handle({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: { ...args, sessionId: 'tab-a' } }
  });
  const rect = { x: 15, y: 20, width: 6, height: 7 };
  for (const [tool, method, args, forwarded] of [
    ['sessions', 'sessions', {}, []],
    ['properties', 'listProperties', {}, []],
    ['properties', 'listProperties', { layerId: 'layer-1', keys: ['layer[layer-1].opacity'] },
      [{ layerId: 'layer-1', keys: ['layer[layer-1].opacity'] }]],
    ['set_property', 'setProperty', { key: 'layer[layer-1].opacity', value: 0.5 }, ['layer[layer-1].opacity', 0.5]],
    ['set_property', 'setProperty', { path: { kind: 'layer', layerId: 'layer-1', field: 'opacity' }, value: 0.5 },
      [{ kind: 'layer', layerId: 'layer-1', field: 'opacity' }, 0.5]],
    ['telemetry', 'getTelemetry', {}, []],
    ['layer_tile_hashes', 'getLayerTileHashes', {}, []],
    ['read_composed', 'readComposedPixels', { rect }, [rect]],
    ['last_receipt', 'getLastReceipt', {}, []],
    ['inject_fault', 'injectFault', { fault: 'device-lost' }, ['device-lost']],
    ['execution_mode', 'executionMode', {}, []],
    ['render_graph', 'getRenderGraph', {}, []]
  ]) {
    const result = await call(`paint_${tool}`, args);
    assert.deepEqual(JSON.parse(result.result.content[0].text), { method, args: forwarded, timeoutMs: 30_000, sessionId: 'tab-a' });
  }

  assert.equal((await call('paint_set_property', { value: 0.5 })).error.code, -32602);
  assert.equal((await call('paint_set_property', {
    key: 'brush.opacity', path: { kind: 'scalar', key: 'brush.opacity' }, value: 0.5
  })).error.code, -32602);
  assert.equal((await call('paint_set_property', {
    path: { kind: 'layer', layerId: null, field: 'opacity' }, value: 0.5
  })).error.code, -32602);
  assert.equal((await call('paint_execution_mode', { mode: 'main' })).error.code, -32602);
  assert.equal((await call('paint_inject_fault', { fault: 'unknown' })).error.code, -32602);
  assert.equal((await call('paint_screenshot', { target: 'layer' })).error.code, -32602);
  assert.equal((await call('paint_visual_diff', { expectedPath: 'a.png', threshold: 256 })).error.code, -32602);
});

test('argument errors, unknown tools, and unknown methods do not call the editor', async () => {
  const seen = [];
  const session = createMcpSession({
    async invoke(method, args) {
      seen.push({ method, args });
      return { method, args };
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2024-11-05') });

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
      if (method === 'replayIntents') {
        return args;
      }

      throw new Error('Paint dev server not reachable at http://127.0.0.1:3030; start it with pnpm --filter @app-game/paint dev');
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2024-11-05') });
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

  const tape = { header: { schema: 'paint-intents', version: 1, seed: 4 }, body: [] };
  const result = await session.handle({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'paint_replay', arguments: { tape } }
  });
  assert.deepEqual(JSON.parse(result.result.content[0].text), [tape, { apply: false }]);

  const ambiguous = await session.handle({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'paint_replay', arguments: { tape, path: 'recording.json' } }
  });
  assert.equal(ambiguous.error.code, -32602);
});

test('newline and Content-Length frames round-trip, including parse errors', async () => {
  const decoder = createFrameDecoder();
  assert.deepEqual(decoder.push('{"a":1}'), []);
  assert.deepEqual(decoder.push('\n{"b":2}\n'), [
    { framing: 'ndjson', text: '{"a":1}' },
    { framing: 'ndjson', text: '{"b":2}' }
  ]);
  assert.deepEqual(decoder.push('COOKIES\n'), [{ framing: 'ndjson', text: 'COOKIES' }]);
  const crlf = createFrameDecoder();
  assert.deepEqual(crlf.push('COOKIES\r\n{"jsonrpc":"2.0","id":1,"method":"ping"}\n'), [
    { framing: 'ndjson', text: 'COOKIES' },
    { framing: 'ndjson', text: '{"jsonrpc":"2.0","id":1,"method":"ping"}' }
  ]);
  const partialHeader = createFrameDecoder();
  assert.deepEqual(partialHeader.push('Content-Len'), []);
  assert.equal(partialHeader.push('gth: 2\r\n\r\n{}')[0].framing, 'content-length');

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
  const frames = readFrames(output, 4);
  input.write('not json\n');
  input.write('COOKIES\r\n');
  input.write(encodeFrame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2024-11-05') }, 'ndjson'));
  input.write(encodeFrame({ jsonrpc: '2.0', id: 2, method: 'ping' }, 'content-length'));
  const [bad, cookies, ready, pong] = await frames;
  input.destroy();
  output.destroy();
  error.destroy();
  assert.equal(JSON.parse(bad.text).error.code, -32700);
  assert.equal(bad.framing, 'ndjson');
  assert.equal(JSON.parse(cookies.text).error.code, -32700);
  assert.equal(cookies.framing, 'ndjson');
  assert.equal(JSON.parse(ready.text).result.serverInfo.name, 'paint-devtools');
  assert.equal(pong.framing, 'content-length');
  assert.deepEqual(JSON.parse(pong.text).result, {});
});

test('reads the dev server URL and reports when it cannot be opened', async () => {
  assert.equal(readDevtoolsUrl([], {}), undefined);
  assert.equal(readDevtoolsUrl([], { PAINT_DEVTOOLS_URL: 'http://localhost:8' }), 'http://localhost:8');
  assert.equal(readDevtoolsUrl(['--url', 'http://127.0.0.1:9/'], {}), 'http://127.0.0.1:9');
  assert.equal(readDevtoolsUrl(['--url', 'http://127.0.0.1:9'], { PAINT_DEVTOOLS_URL: 'http://localhost:8' }), 'http://127.0.0.1:9');
  assert.throws(() => readDevtoolsUrl(['--url'], {}), /--url/);
  assert.equal(devServerUnreachable('http://127.0.0.1:3030'),
    'Paint dev server not reachable at http://127.0.0.1:3030; start it with pnpm --filter @app-game/paint dev');
  assert.equal(noPaintTab('http://127.0.0.1:3030'),
    'No Paint browser tab connected; open http://127.0.0.1:3030 in a browser');

  const failing = createPaintBridge({
    url: 'http://127.0.0.1:9',
    token: 'test-token',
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
  const bridge = createPaintBridge({ url: 'http://127.0.0.1:3030', token: 'test-token', WebSocket: scriptedSocket() });
  await assert.rejects(bridge.call('getState', []), (error) => {
    assert.equal(error.message, noPaintTab('http://127.0.0.1:3030'));
    return true;
  });

  const again = createPaintBridge({ url: 'http://127.0.0.1:3030', token: 'test-token', WebSocket: scriptedSocket({ ok: true, result: { revision: 2 } }) });
  assert.deepEqual(await again.call('getState'), { revision: 2 });
  again.close();
});

test('initialize validates params and negotiates to the latest supported revision', async () => {
  assert.deepEqual(supportedProtocolVersions, ['2024-11-05', '2025-06-18']);
  const session = createMcpSession({ async invoke() { return null; } });
  const empty = await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(empty.error.code, -32602);
  const blocked = await session.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(blocked.error.code, -32600);

  const batch = await session.handle([
    { jsonrpc: '2.0', id: 3, method: 'initialize', params: initParams('2025-06-18') }
  ]);
  assert.equal(batch.error.code, -32600);
  const stillBlocked = await session.handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  assert.equal(stillBlocked.error.code, -32600);

  const negotiated = await session.handle({
    jsonrpc: '2.0', id: 5, method: 'initialize', params: initParams('2025-03-26')
  });
  assert.equal(negotiated.error, undefined);
  assert.equal(negotiated.result.protocolVersion, '2025-06-18');
  assert.deepEqual(await session.handle({ jsonrpc: '2.0', id: 6, method: 'ping' }), {
    jsonrpc: '2.0', id: 6, result: {}
  });

  const echoed = createMcpSession({ async invoke() { return null; } });
  const old = await echoed.handle({
    jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2024-11-05')
  });
  assert.equal(old.result.protocolVersion, '2024-11-05');
});

test('correlated operator errors and unconfirmed replies keep their request IDs', async () => {
  const results = [
    { status: 'rolled-back', reason: 'Transform canceled.', requestId: 'undo' },
    { status: 'refused', code: 'invalid-params', reason: 'Out of range.', requestId: 'write' },
    { status: 'accepted', reason: 'Connection closed before reply.', requestId: 'forwarded' }
  ];
  const session = createMcpSession({ async invoke() { return results.shift(); } });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2025-06-18') });

  for (const [index, [status, requestId, isError]] of [
    ['rolled-back', 'undo', true], ['refused', 'write', true], ['accepted', 'forwarded', undefined]
  ].entries()) {
    const response = await session.handle({
      jsonrpc: '2.0', id: index + 2, method: 'tools/call',
      params: { name: 'paint_dispatch', arguments: { id: 'history.undo' } }
    });
    const value = JSON.parse(response.result.content[0].text);
    assert.equal(value.status, status);
    assert.equal(value.requestId, requestId);
    assert.equal(response.result.isError, isError);
    if (status === 'accepted') {
      assert.match(value.message, /unconfirmed/i);
    }
  }
});

test('failed operator outcomes are tool errors and huge pixel rects are rejected', async () => {
  const seen = [];
  const session = createMcpSession({
    async invoke(method, args, timeoutMs) {
      seen.push({ method, args, timeoutMs });
      if (method === 'dispatch' && args[0] === 'missing.op') {
        return { status: 'refused', code: 'unknown-operator', reason: 'Unknown operator', requestId: 'unknown' };
      }

      if (method === 'dispatch' && args[0] === 'file.import') {
        return { status: 'rolled-back', reason: 'Corrupt drawing', requestId: 'import' };
      }

      if (method === 'dispatch' && args[0] === 'transform.cancel') {
        return { status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true, requestId: 'cancel' };
      }

      if (method === 'dispatch') {
        return { status: 'refused', code: 'disabled', reason: 'Nothing to undo.', requestId: 'disabled' };
      }

      return { ok: true };
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2025-06-18') });

  const unknown = await session.handle({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'paint_dispatch', arguments: { id: 'missing.op' } }
  });
  assert.equal(unknown.result.isError, true);
  assert.deepEqual(JSON.parse(unknown.result.content[0].text), { status: 'refused', code: 'unknown-operator', reason: 'Unknown operator', requestId: 'unknown' });

  const failed = await session.handle({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'paint_dispatch', arguments: { id: 'file.import' } }
  });
  assert.equal(failed.result.isError, true);
  assert.deepEqual(JSON.parse(failed.result.content[0].text), {
    status: 'rolled-back', reason: 'Corrupt drawing', requestId: 'import'
  });

  const disabled = await session.handle({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'paint_dispatch', arguments: { id: 'history.undo' } }
  });
  assert.equal(disabled.result.isError, true);
  assert.match(JSON.parse(disabled.result.content[0].text).reason, /undo/);

  const ok = await session.handle({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'paint_dispatch', arguments: { id: 'transform.cancel' } }
  });
  assert.equal(ok.result.isError, undefined);
  assert.deepEqual(JSON.parse(ok.result.content[0].text), {
    status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true, requestId: 'cancel'
  });

  const tooSlow = await session.handle({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'paint_wait_settled', arguments: { timeoutMs: maxEditorTimeoutMs + 1 } }
  });
  assert.equal(tooSlow.error.code, -32602);

  const waited = await session.handle({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'paint_wait_settled', arguments: { timeoutMs: maxEditorTimeoutMs } }
  });
  assert.equal(waited.result.isError, undefined);
  const waitCall = seen.find((call) => call.method === 'waitSettled');
  assert.equal(waitCall.timeoutMs, maxEditorTimeoutMs + toolGraceMs);
  assert.ok(waitCall.timeoutMs + bridgeClientGraceMs <= maxBridgeTimeoutMs);
  assert.equal(clientTimerDelay(maxTimerDelayMs), maxTimerDelayMs);
  assert.equal(clientTimerDelay(waitCall.timeoutMs), waitCall.timeoutMs + bridgeClientGraceMs);

  const before = seen.length;
  const huge = await session.handle({
    jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: {
      name: 'paint_read_pixels',
      arguments: { source: 'presented', rect: { x: 0, y: 0, width: 20_000, height: 20_000 } }
    }
  });
  assert.equal(huge.result.isError, true);
  assert.match(huge.result.content[0].text, /smaller rect/);
  assert.equal(seen.length, before);

  const small = await session.handle({
    jsonrpc: '2.0', id: 9, method: 'tools/call',
    params: {
      name: 'paint_read_pixels',
      arguments: { source: 'presented', rect: { x: 0, y: 0, width: 2, height: 2 } }
    }
  });
  assert.equal(small.result.isError, undefined);
  assert.equal(seen.length, before + 1);
});

test('credential file is private, outside the project, and overrides via the environment', async () => {
  const path = devtoolsCredentialPath(9);
  assert.equal(path.startsWith(tmpdir()), true);
  assert.match(path, new RegExp(`paint-devtools-${process.getuid()}`));
  assert.equal(path.includes(`${sep}apps${sep}paint${sep}`), false);

  const held = createServer();
  await new Promise((resolve) => held.listen(0, '127.0.0.1', resolve));
  const port = /** @type {import('node:net').AddressInfo} */ (held.address()).port;
  const file = writeDevtoolsCredential(port, {
    url: `http://127.0.0.1:${port}`, token: 'abc', pid: process.pid, instance: 'instance'
  });

  try {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readDevtoolsToken(`http://127.0.0.1:${port}`, {}), 'abc');
    assert.equal(readDevtoolsToken(`http://localhost:${port}`, {}), 'abc');
    assert.equal(readDevtoolsToken(`http://[::1]:${port}`, {}), 'abc');
    assert.equal(readDevtoolsToken(`http://127.0.0.1:${port}`, { PAINT_DEVTOOLS_TOKEN: 'override' }), 'override');
  } finally {
    removeDevtoolsCredential(port, 'instance');
    held.close();
  }
});

test('the MCP client sends the token subprotocol and the shared payload cap', async () => {
  /** @type {{ url?: string, protocols?: string[], options?: { maxPayload?: number } }} */
  const seen = {};
  const bridge = createPaintBridge({
    url: 'http://127.0.0.1:9',
    token: 'abc',
    instance: 'inst',
    openTimeoutMs: 50,
    WebSocket: class extends EventTarget {
      static OPEN = 1;
      constructor(url, protocols, options) {
        super();
        seen.url = url;
        seen.protocols = protocols;
        seen.options = options;
        queueMicrotask(() => {
          this.dispatchEvent(new Event('error'));
          this.dispatchEvent(new Event('close'));
        });
      }
      send() {}
      close() {}
    }
  });
  await assert.rejects(bridge.call('getState'), /not reachable/);
  assert.deepEqual(seen.protocols, [
    `${devtoolsClientProtocolPrefix}abc`,
    `${devtoolsInstanceProtocolPrefix}inst`
  ]);
  assert.equal(seen.options?.maxPayload, maxPayloadBytes);
});

test('logs go to stderr and stdout stays empty until a frame is written', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const error = new PassThrough();
  let stdout = '';
  let stderr = '';
  output.setEncoding('utf8');
  error.setEncoding('utf8');
  output.on('data', (chunk) => { stdout += chunk; });
  error.on('data', (chunk) => { stderr += chunk; });
  startPaintDevtoolsMcp({
    input,
    output,
    error,
    createBridge() {
      return { async call() { return null; } };
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(stderr, /Paint DevTools MCP/);
  assert.equal(stdout, '');
  input.destroy();
  output.destroy();
  error.destroy();
});

test('only the cached trace bypasses a pending mutation, and page trace timeouts are tool errors', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const breadcrumbs = [{ seq: 1, kind: 'request' }];
  const mutation = Promise.withResolvers();
  const seen = [];
  startPaintDevtoolsMcp({
    input, output,
    argv: ['--url=http://localhost:9'],
    createBridge: () => ({
      async call(method) {
        seen.push(method);
        if (method === 'dispatch') {
          return mutation.promise;
        }

        if (method === 'getTrace') {
          throw new DevtoolsBridgeError('Trace timed out', 'timeout', 'tab-a', breadcrumbs);
        }

        assert.equal(method, 'getBreadcrumbs');
        return { breadcrumbs };
      }
    })
  });

  const send = (id, method, params) => input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const call = (id, name, args) => send(id, 'tools/call', { name, arguments: args });
  const responses = readFrames(output, 4);
  try {
    send(1, 'initialize', initParams('2025-06-18'));
    call(2, 'paint_dispatch', { id: 'history.undo' });
    call(3, 'paint_trace', {});
    call(4, 'paint_trace', { breadcrumbsOnly: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...seen].sort(), ['dispatch', 'getBreadcrumbs']);
    mutation.resolve({ status: 'ok' });

    const frames = await responses;
    const trace = frames.map(({ text }) => JSON.parse(text)).find(({ id }) => id === 3);
    assert.equal(trace.result.isError, true);
    assert.deepEqual(JSON.parse(trace.result.content[0].text), {
      error: 'Trace timed out', code: 'timeout', sessionId: 'tab-a', breadcrumbs
    });
  } finally {
    mutation.resolve({ status: 'ok' });
    await responses.catch(() => {});
    input.destroy();
    output.destroy();
  }
});

test('pins a multi-step trace to the session selected by the bridge on its first call', async () => {
  const calls = [];
  const bridge = createPaintBridge({
    url: 'http://127.0.0.1:9', token: 'test',
    WebSocket: class extends scriptedSocket(null) {
      send(data) {
        const call = JSON.parse(data);
        if (call.type !== 'client.call') {
          return;
        }

        calls.push([call.method, call.sessionId]);
        queueMicrotask(() => {
          const frame = (payload) => this.dispatchEvent(new FrameEvent(JSON.stringify({ id: call.id, ...payload })));
          if (call.method === 'clearTrace') {
            frame({ type: 'bridge.selected', sessionId: 'tab-a' });
          }

          frame(call.method === 'clearTrace' || call.sessionId === 'tab-a'
            ? { type: 'bridge.result', ok: true, result: {} }
            : { type: 'bridge.result', ok: false, code: 'ambiguous-session', error: 'Two tabs are connected.' });
        });
      }
    }
  });
  const session = createMcpSession({ invoke: bridge.call });
  try {
    await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2025-06-18') });
    const reply = await session.handle({
      jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'paint_trace', arguments: { clear: true } }
    });
    assert.equal(reply.result.isError, undefined);
    assert.deepEqual(calls, [['clearTrace', undefined], ['getTrace', 'tab-a']]);
  } finally {
    bridge.close();
  }
});

test('initialize requires capabilities and clientInfo, and request ids are strings or integers', async () => {
  const session = createMcpSession({ async invoke() { return null; } });
  const missingInfo = await session.handle({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {} }
  });
  assert.equal(missingInfo.error.code, -32602);
  assert.match(missingInfo.error.message, /clientInfo/);

  const badCapabilities = await session.handle({
    jsonrpc: '2.0', id: 2, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: [], clientInfo: { name: 't', version: '1' } }
  });
  assert.equal(badCapabilities.error.code, -32602);
  assert.match(badCapabilities.error.message, /capabilities/);

  const badInfo = await session.handle({
    jsonrpc: '2.0', id: 3, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 1, version: '1' } }
  });
  assert.equal(badInfo.error.code, -32602);

  const fraction = await session.handle({
    jsonrpc: '2.0', id: 1.5, method: 'initialize', params: initParams('2025-06-18')
  });
  assert.equal(fraction.error.code, -32600);
  assert.equal(fraction.id, null);

  const nil = await session.handle({ jsonrpc: '2.0', id: null, method: 'ping' });
  assert.equal(nil.error.code, -32600);
  assert.equal(nil.id, null);

  const stillBlocked = await session.handle({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
  assert.equal(stillBlocked.error.code, -32600);

  const ready = await session.handle({
    jsonrpc: '2.0', id: 'boot', method: 'initialize', params: initParams('2025-06-18')
  });
  assert.equal(ready.error, undefined);
  assert.equal(ready.id, 'boot');
  assert.equal(ready.result.protocolVersion, '2025-06-18');
});

test('leading spaces count toward the NDJSON frame cap, across chunks', () => {
  const decoder = createFrameDecoder();
  const spaces = Buffer.alloc(32 * 1024 * 1024, 0x20);
  assert.deepEqual(decoder.push(spaces), []);
  assert.deepEqual(decoder.push(spaces), []);
  const [oversized, next] = decoder.push(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n`);
  assert.match(oversized.error ?? '', /exceeded 64MB/);
  assert.equal(JSON.parse(next.text).id, 2);

  // The same spaces before a Content-Length frame count too, whether its header name arrives whole or split.
  for (const split of ['Content-Length: 2\r\n\r\n{}', 'Content-']) {
    const framed = createFrameDecoder();
    framed.push(spaces);
    framed.push(spaces);
    const [first] = [...framed.push(split), ...framed.push(split === 'Content-' ? 'Length: 2\r\n\r\n{}' : '')];
    assert.match(first?.error ?? '', /exceeded 64MB/, split);
  }
});

test('Content-Length trailing junk and an over-long length do not stall the next frame', () => {
  const junk = createFrameDecoder();
  const frames = junk.push('Content-Length: 2 extra\r\n\r\n{"a":1}\n');
  assert.equal(frames[0].error !== undefined, true);
  assert.equal(frames.at(-1).text, '{"a":1}');

  const over = createFrameDecoder();
  const declared = 64 * 1024 * 1024 + 10;
  const first = over.push(`Content-Length: ${declared}\r\n\r\nHELLO`);
  assert.match(first[0].error, /64MB/);
  assert.deepEqual(over.push('{"b":2}\n'), []);

  const sameChunk = createFrameDecoder();
  const line = Buffer.alloc(64 * 1024 * 1024 + 1, 0x61);
  const accepted = sameChunk.push(Buffer.concat([line, Buffer.from('\n{"ok":1}\n')]));
  assert.match(accepted[0].error, /64MB/);
  assert.equal(accepted[0].text, '');
  assert.equal(accepted[1].text, '{"ok":1}');

  const split = createFrameDecoder();
  assert.deepEqual(split.push(Buffer.alloc(64 * 1024 * 1024 + 1, 0x62)), []);
  const resumed = split.push(Buffer.from('zz\n{"ok":2}\n'));
  assert.match(resumed[0].error, /64MB/);
  assert.equal(resumed[1].text, '{"ok":2}');

  const zeros = createFrameDecoder();
  const padded = zeros.push(`Content-Length: ${'0'.repeat(20)}2\r\n\r\n{}\n{"b":2}\n`);
  assert.equal(padded[0].text, '{}');
  assert.equal(padded[1].text, '{"b":2}');

  const exact = createFrameDecoder();
  const declaredBody = 64 * 1024 * 1024 + 8;
  const header = `Content-Length: ${'0'.repeat(12)}${declaredBody}\r\n\r\n`;
  const rejected = exact.push(header);
  assert.match(rejected[0].error, /64MB/);
  assert.equal(rejected[0].fatal, undefined);
  exact.push(Buffer.alloc(declaredBody - 1));
  const after = exact.push(Buffer.concat([Buffer.from('Z'), Buffer.from('{"b":2}\n')]));
  assert.equal(after[0].text, '{"b":2}');

  const unbounded = createFrameDecoder();
  const fatal = unbounded.push(`Content-Length: ${'9'.repeat(20)}\r\n\r\n{"b":2}\n`);
  assert.equal(fatal[0].fatal, true);
  assert.match(fatal[0].error, /bounded decimal/);
  assert.deepEqual(unbounded.push('{"c":3}\n'), []);
});

test('a whole presented frame is budgeted from paint_state', async () => {
  /** @type {{ width: number, height: number }} */
  let presented = { width: 5120, height: 4096 };
  /** @type {string[]} */
  const seen = [];
  const session = createMcpSession({
    async invoke(method) {
      seen.push(method);

      if (method === 'getState') {
        return { presented };
      }

      return { width: presented.width, height: presented.height };
    }
  });
  await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2025-06-18') });
  const huge = await session.handle({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'paint_read_pixels', arguments: { source: 'presented' } }
  });
  assert.equal(huge.result.isError, true);
  assert.match(huge.result.content[0].text, /presented frame/);
  assert.match(huge.result.content[0].text, /smaller rect/);
  assert.deepEqual(seen, ['getState']);

  presented = { width: 2, height: 2 };
  const small = await session.handle({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'paint_read_pixels', arguments: { source: 'presented' } }
  });
  assert.equal(small.result.isError, undefined);
  assert.deepEqual(seen, ['getState', 'getState', 'readPresentedPixels']);
});

test('refuses a symlinked credential, a loose mode, and a directory others can read', () => {
  const root = mkdtempSync(join(tmpdir(), 'paint-devtools-credential-'));

  try {
    const real = join(root, 'real');
    mkdirSync(real, { mode: 0o700 });
    chmodSync(real, 0o700);
    const link = join(root, 'link');
    symlinkSync(real, link);
    assert.throws(() => writeDevtoolsCredential(1, credential(1), link), /not a real directory/);

    const loose = join(root, 'loose');
    mkdirSync(loose, { mode: 0o755 });
    chmodSync(loose, 0o755);
    assert.throws(() => writeDevtoolsCredential(1, credential(1), loose), /group or others/);

    const dir = join(root, 'dir');
    mkdirSync(dir, { mode: 0o700 });
    chmodSync(dir, 0o700);
    const file = writeDevtoolsCredential(4, credential(4, process.pid), dir);
    assert.equal(lstatSync(file).isSymbolicLink(), false);
    assert.equal(lstatSync(file).uid, process.getuid());
    const other = join(dir, 'other.json');
    writeFileSync(other, `${JSON.stringify(credential(4, process.pid))}\n`, { mode: 0o600 });
    unlinkSync(file);
    symlinkSync(other, file);
    assert.throws(() => readDevtoolsToken('http://127.0.0.1:4', {}, dir), /symlink/);

    unlinkSync(file);
    writeFileSync(file, `${JSON.stringify(credential(4, process.pid))}\n`, { mode: 0o644 });
    assert.throws(() => readDevtoolsToken('http://127.0.0.1:4', {}, dir), /0600/);

    writeDevtoolsCredential(4, credential(4, deadPid()), dir);
    assert.throws(() => readDevtoolsToken('http://127.0.0.1:4', {}, dir), /not running/);

    writeDevtoolsCredential(4, { url: 'http://127.0.0.1:4', token: 'other', pid: process.pid, instance: 'instance' }, dir);
    assert.equal(readDevtoolsToken('http://localhost:4', {}, dir), 'other');
    assert.equal(readDevtoolsToken('http://[::1]:4', {}, dir), 'other');
    writeDevtoolsCredential(4, { url: 'http://127.0.0.1:9', token: 'other', pid: process.pid, instance: 'instance' }, dir);
    assert.throws(() => readDevtoolsToken('http://localhost:4', {}, dir), /127\.0\.0\.1:9/);
    assert.throws(() => readDevtoolsToken('http://192.168.1.8:4', {}, dir), /will not read/);
    assert.equal(readDevtoolsToken('http://192.168.1.8:4', { PAINT_DEVTOOLS_TOKEN: 'override' }, dir), 'override');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses a symlinked credential directory, a fifo, and another server instance', () => {
  const root = mkdtempSync(join(tmpdir(), 'paint-devtools-credential-edge-'));

  try {
    const real = join(root, 'real');
    mkdirSync(real, { mode: 0o700 });
    chmodSync(real, 0o700);
    const file = writeDevtoolsCredential(4, credential(4), real);
    const link = join(root, 'link');
    symlinkSync(real, link);
    assert.throws(() => readDevtoolsToken('http://127.0.0.1:4', {}, link), /not a real directory/);
    assert.throws(() => removeDevtoolsCredential(4, 'instance', link), /not a real directory/);
    assert.equal(existsSync(file), true);

    removeDevtoolsCredential(4, 'other-instance', real);
    assert.equal(existsSync(file), true);
    removeDevtoolsCredential(4, 'instance', real);
    assert.equal(existsSync(file), false);

    const fifoDir = join(root, 'fifo-dir');
    mkdirSync(fifoDir, { mode: 0o700 });
    chmodSync(fifoDir, 0o700);
    const fifo = join(fifoDir, '4.json');

    if (!tryMkfifo(fifo)) {
      return;
    }

    const started = Date.now();
    assert.throws(() => readDevtoolsToken('http://127.0.0.1:4', {}, fifoDir), /not a regular file/);
    assert.throws(() => removeDevtoolsCredential(4, 'instance', fifoDir), /not a regular file/);
    assert.ok(Date.now() - started < 2_000);
    assert.equal(existsSync(fifo), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unbounded Content-Length is reported on stderr and drops later frames', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const error = new PassThrough();
  let stderr = '';
  error.setEncoding('utf8');
  error.on('data', (chunk) => { stderr += chunk; });
  startPaintDevtoolsMcp({ input, output, error });
  const frames = readFrames(output, 1);
  input.write(`Content-Length: ${'9'.repeat(20)}\r\n\r\n{"a":1}\n`);
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  const [only] = await frames;
  await new Promise((resolve) => setImmediate(resolve));
  input.destroy();
  output.destroy();
  error.destroy();
  assert.equal(JSON.parse(only.text).error.code, -32700);
  assert.equal(only.framing, 'content-length');
  assert.match(stderr, /bounded decimal/);
});

test('reads the credential on each connection and does not exit while Vite is down', async () => {
  const held = createServer();
  await new Promise((resolve) => held.listen(0, '127.0.0.1', resolve));
  const port = /** @type {import('node:net').AddressInfo} */ (held.address()).port;
  const url = `http://127.0.0.1:${port}`;
  /** @type {string[][]} */
  const seen = [];
  const bridge = createPaintBridge({
    url,
    env: {},
    openTimeoutMs: 50,
    WebSocket: class extends EventTarget {
      static OPEN = 1;
      constructor(_url, protocols) {
        super();
        seen.push(protocols);
        queueMicrotask(() => {
          this.dispatchEvent(new Event('error'));
          this.dispatchEvent(new Event('close'));
        });
      }
      send() {}
      close() {}
    }
  });

  try {
    await assert.rejects(bridge.call('getState'), /token file not found/);
    assert.equal(seen.length, 0);
    writeDevtoolsCredential(port, credential(port, deadPid()));
    await assert.rejects(bridge.call('getState'), /not running/);
    assert.equal(seen.length, 0);
    writeDevtoolsCredential(port, credential(port, process.pid, 'fresh', 'fresh-instance'));
    await assert.rejects(bridge.call('getState'), /not reachable/);
    assert.deepEqual(seen.at(-1), [
      `${devtoolsClientProtocolPrefix}fresh`,
      `${devtoolsInstanceProtocolPrefix}fresh-instance`
    ]);

    // An alias of the published address dials the published one: an IPv4-only Vite refuses [::1].
    /** @type {string[]} */
    const dialed = [];
    const alias = createPaintBridge({
      url: `http://[::1]:${port}`,
      env: {},
      openTimeoutMs: 50,
      WebSocket: class extends EventTarget {
        static OPEN = 1;
        constructor(target) {
          super();
          dialed.push(target);
          queueMicrotask(() => {
            this.dispatchEvent(Object.assign(new Event('error'), { message: `Unexpected server response: ${dialed.length === 1 ? 401 : 403}` }));
            this.dispatchEvent(new Event('close'));
          });
        }
        send() {}
        close() {}
      }
    });
    await assert.rejects(alias.call('getState'), /rejected the DevTools credential/);
    assert.deepEqual(dialed, [`ws://127.0.0.1:${port}/__paint_devtools_ws`]);
    await assert.rejects(alias.call('getState'), /only loopback clients may connect/);
  } finally {
    removeDevtoolsCredential(port, 'instance');
    removeDevtoolsCredential(port, 'fresh-instance');
    held.close();
  }

  const input = new PassThrough();
  const output = new PassThrough();
  const error = new PassThrough();
  let exits = 0;
  startPaintDevtoolsMcp({
    argv: ['--url', 'http://127.0.0.1:9'],
    env: {},
    input,
    output,
    error,
    exit() {
      exits += 1;
    }
  });
  const frames = readFrames(output, 2);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initParams('2025-06-18') })}\n`);
  input.write(`${JSON.stringify({
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'paint_state', arguments: {} }
  })}\n`);
  const [ready, failed] = await frames;
  input.destroy();
  output.destroy();
  error.destroy();
  assert.equal(exits, 0);
  assert.equal(JSON.parse(ready.text).result.serverInfo.name, 'paint-devtools');
  assert.equal(JSON.parse(failed.text).result.isError, true);
  assert.match(JSON.parse(failed.text).result.content[0].text, /token file not found/);
});

/**
 * @param {string} protocolVersion
 */
function initParams(protocolVersion) {
  return {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test', version: '0' }
  };
}

/**
 * @param {number} port
 * @param {number} [pid]
 * @param {string} [token]
 * @param {string} [instance]
 */
function credential(port, pid = process.pid, token = 'abc', instance = 'instance') {
  return { url: `http://127.0.0.1:${port}`, token, pid, instance };
}

/** @param {string} path */
function tryMkfifo(path) {
  try {
    execFileSync('mkfifo', [path], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function deadPid() {
  for (let pid = 1_000_000; pid < 1_002_000; pid += 1) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
        return pid;
      }
    }
  }

  throw new Error('Could not find an unused pid.');
}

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
