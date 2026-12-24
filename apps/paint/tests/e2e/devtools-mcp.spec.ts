import type { RenderGraphSnapshot } from '@app-game/paint-core/testing/gpu/renderGraph';
import { execFile, spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { paintDevtoolsSocketPath } from '../../src/features/debug/devtoolsPath';
import type { PaintBreadcrumb } from '../../src/features/debug/paintBreadcrumbSchema';
import type { PaintDebugApi, PaintDebugState } from '../../src/features/debug/paintDebug';
import type { PaintTrace, PaintTraceError } from '../../src/features/debug/paintTrace';
import type { InputRecording } from '../../src/features/recording/inputRecording';
import type { LegoUiActionResult, LegoUiHitTestResult, LegoUiState } from '../../src/variants/lego/debug/legoDebug';
import { expect, observePaintPage, test } from './support/fixtures';

const script = fileURLToPath(new URL('../../scripts/paint-devtools-mcp.mjs', import.meta.url));

type Session = { sessionId: string; url: string; title: string; visibility: string; executionMode: string; connectedAt: number; lastSeen: number };
type Capture = { path: string; width: number; height: number; hash: string };
type Trace = PaintTrace & { sessionId: string; breadcrumbs: PaintBreadcrumb[] };

test.describe('MCP pen tools', () => {
  test.use({ breadcrumbSink: false });

  test('keeps raw packet timestamps, pressure and tilt when centering on the live canvas', async ({ paint, baseURL }, testInfo) => {
    await paint.goto();
    const mcp = await connectMcp(baseURL);
    try {
      const fixture = new URL('../fixtures/recordings/pen-mask/recording.json', import.meta.url);
      const take: InputRecording = JSON.parse(await readFile(fixture, 'utf8'));
      const [down, first, second, ...rest] = take.events.filter(event => event.kind === 'pointer');
      if (!down || !first || !second) {
        throw new Error('The pen fixture needs a down and two moves.');
      }

      take.events = [
        down, { ...second, type: 'pointerrawupdate', coalesced: [{ ...first, tiltX: 12 }, second] }, second, ...rest
      ];
      const path = testInfo.outputPath('raw.json');
      await writeFile(path, JSON.stringify(take));

      const batch = await paint.page.evaluateHandle(() => {
        const samples: { age: number; dx: number; tilt: number; pressure: number }[] = [];
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Drawing canvas"]')!;
        canvas.addEventListener('pointerrawupdate', packet => {
          if (packet instanceof PointerEvent) {
            for (const sample of packet.getCoalescedEvents()) {
              samples.push({
                age: packet.timeStamp - sample.timeStamp, dx: packet.clientX - sample.clientX,
                tilt: sample.tiltX, pressure: sample.pressure
              });
            }
          }
        }, { once: true });
        return samples;
      });
      expect(await mcp.call('paint_pen_replay', { source: { path } })).toMatchObject({
        input: { rawUpdates: 1, coalescedSamples: 2 }, errors: []
      });
      expect(await batch.jsonValue()).toEqual([
        { age: expect.closeTo(24), dx: 16, tilt: 12, pressure: expect.closeTo(0.38) },
        { age: 0, dx: 0, tilt: 0, pressure: expect.closeTo(0.62) }
      ]);
    } finally {
      await mcp.close();
    }
  });

  for (const mode of ['worker', 'main'] as const) {
    test(`replays, measures and compares the same stroke in ${mode}`, async ({ paint, baseURL }, testInfo) => {
      await paint.goto(mode);
      const mcp = await connectMcp(baseURL);
      try {
        const recordingId = 'fixture:pen-mask';
        const library = await mcp.call<{ recordings: string[] }>('paint_pen_library');
        expect(library.recordings).toContain(recordingId);
        expect(await mcp.call('paint_pen_library', { recordingId })).toMatchObject({
          strokes: [{ index: 1, events: 7, durationMs: 144 }]
        });
        const outputDir = testInfo.outputPath('pen');
        const generated = await mcp.call<{ source: { path: string }; inputHash: string }>('paint_pen_generate', {
          source: { recordingId }, shape: 'line', speed: 0.75, bend: 30, pressure: 0.8, outputDir
        });
        const { source, inputHash } = generated;
        const baseline = await mcp.call<string>('paint_document_hash');
        const result = await mcp.call<{
          passed: boolean; failures: string[]; identicalHashes: boolean; capture: Capture;
          runs: { documentHash: string; timing: { processedInputAgeMs: { p95: number } } }[];
        }>('paint_brush_benchmark', { source, runs: 2, outputDir });

        expect(result).toMatchObject({
          passed: true, failures: [], identicalHashes: true, baselineHash: baseline, input: { inputHash, durationMs: 192 }
        });
        expect(result.runs).toHaveLength(2);
        for (const run of result.runs) {
          expect(run.timing.processedInputAgeMs.p95).toBeGreaterThanOrEqual(0);
          expect(run.documentHash).not.toBe(baseline);
        }
        expect(await mcp.call('paint_document_hash')).toBe(baseline);
        const expectedPath = result.capture.path;
        const blank = await mcp.call<{
          mismatchedPixels: number; geometry: { missingPixels: number; maxCenterShift: number | null };
        }>('paint_stroke_compare', { expectedPath, outputDir });
        expect(blank.mismatchedPixels).toBeGreaterThan(0);
        expect(blank.geometry.missingPixels).toBeGreaterThan(0);
        expect(blank.geometry.maxCenterShift).toBeNull();
        expect(await mcp.call('paint_pen_replay', { source })).toMatchObject({
          input: { inputHash }, documentHash: result.runs[0]!.documentHash, receipt: { kind: 'stroke', status: 'committed' },
          timing: { label: mode }, errors: []
        });
        expect(await mcp.call('paint_stroke_compare', { expectedPath, outputDir })).toMatchObject({
          mismatchedPixels: 0, geometry: { missingPixels: 0, extraPixels: 0, maxCenterShift: 0, maxWidthDelta: 0, gaps: 0 }
        });

        await paint.assertNoUnexpectedErrors();
      } finally {
        await mcp.close();
      }
    });
  }
});

test('MCP server drives the live editor through the dev bridge', async ({ paint, baseURL }, testInfo) => {
  if (!baseURL) {
    throw new Error('Playwright baseURL is required.');
  }

  await paint.goto();
  const mcp = startDevtoolsMcp(baseURL);

  try {
    const initialized = await mcp.request<{
      serverInfo: { name: string };
      capabilities: { tools: { listChanged: boolean } };
    }>('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'paint-e2e', version: '0.0.0' }
    });
    expect(initialized.serverInfo).toMatchObject({ name: 'paint-devtools' });
    expect(initialized.capabilities.tools.listChanged).toBe(false);
    mcp.notify('notifications/initialized');

    const listed = await mcp.request<{
      tools: { name: string; inputSchema: { type?: string; additionalProperties?: boolean } }[];
    }>('tools/list');
    const names = listed.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      'paint_list_operators',
      'paint_properties',
      'paint_dispatch',
      'paint_wait_settled',
      'paint_document_hash',
      'paint_synth_stroke',
      'paint_inspect_pixel'
    ]));
    expect(listed.tools.find((tool) => tool.name === 'paint_dispatch')?.inputSchema)
      .toMatchObject({ type: 'object', additionalProperties: false });

    await expect.poll(async () => {
      try {
        await mcp.call('paint_list_operators', {}, 5_000);
        return 'ready';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, { timeout: 20_000 }).toBe('ready');

    const operators = await mcp.call<ReturnType<PaintDebugApi['listOperators']>>('paint_list_operators');
    expect(operators.find(({ id }) => id === 'history.redo')).toMatchObject({
      modal: 'history', scope: 'document', paramsOptional: true, params: { type: 'object', additionalProperties: false }
    });
    expect(operators).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'history.undo', enabled: expect.any(Boolean) }),
      expect.objectContaining({ id: 'history.redo' })
    ]));

    const [session] = await mcp.call<Session[]>('paint_sessions');
    const options = { sessionId: session!.sessionId };
    const state = await mcp.call<PaintDebugState>('paint_state', options);
    const properties = await mcp.call<ReturnType<PaintDebugApi['listProperties']>>('paint_properties', options);
    // The nine live session values, the brush studio's settings, then the keyed layer templates, which carry no
    // value until a layer is bound.
    const scalar = ({ key }: { key: string }) => !key.startsWith('layer[') && !key.startsWith('brush.setting[');
    expect(properties.filter(scalar)).toMatchObject([
      { key: 'brush.size', value: state.brush.size },
      { key: 'brush.opacity', value: state.brush.opacity },
      { key: 'color.value', value: state.brush.color },
      { key: 'color.background', value: expect.any(String) },
      { key: 'view.zoom', value: state.camera.zoom },
      { key: 'view.angle', value: state.camera.angle },
      { key: 'view.mirrored', value: state.camera.mirrored },
      { key: 'view.fullscreen', value: expect.any(Boolean) },
      { key: 'symmetry.mode', value: expect.any(String) }
    ]);
    expect(properties.find(({ key }) => key === 'brush.setting[flow]')).toMatchObject({
      writeOperator: 'brush.setSetting',
      value: expect.any(Number)
    });
    const templates = properties.filter(({ key }) => key.startsWith('layer[id].'));
    expect(templates).toMatchObject(
      ['name', 'visible', 'opacity', 'fill', 'blend', 'alphaLock', 'clipping'].map((name) => ({
        key: `layer[id].${name}`,
        scope: { kind: 'layerId' },
        writeOperator: 'layer.action'
      }))
    );
    expect(templates.every((template) => !('value' in template))).toBe(true);

    const baseline = await mcp.call<string>('paint_document_hash');
    expect(typeof baseline).toBe('string');
    expect(await mcp.call('paint_start_intents')).toEqual({ recording: true });
    await mcp.call('paint_synth_stroke', {
      stroke: {
        coordinates: 'viewport',
        points: [
          { x: 380, y: 320, time: 0, pressure: 0.9 },
          { x: 460, y: 340, time: 60, pressure: 0.9 },
          { x: 540, y: 360, time: 120, pressure: 0.9 }
        ]
      }
    });
    await mcp.call('paint_wait_settled', { persisted: true });
    const painted = await mcp.call<string>('paint_document_hash');
    expect(painted).not.toBe(baseline);

    const inspected = await mcp.call<Record<string, unknown>>('paint_inspect_pixel', { x: 0, y: 0 });
    expect(inspected).toMatchObject({
      point: { x: 0, y: 0 },
      inBounds: true,
      documentHash: painted,
      finalRgba: [expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)]
    });

    await mcp.call('paint_dispatch', { id: 'transform.toggle' });
    expect(await mcp.call('paint_dispatch', { id: 'transform.cancel' })).toMatchObject({
      status: 'rolled-back', canceledModal: true, requestId: expect.any(String)
    });
    expect(await mcp.call<string>('paint_document_hash')).toBe(painted);

    expect(await mcp.call('paint_dispatch', { id: 'history.undo' })).toMatchObject({ status: 'committed', requestId: expect.any(String) });
    await mcp.call('paint_wait_settled');
    expect(await mcp.call('paint_document_hash')).toBe(baseline);

    expect(await mcp.call('paint_dispatch', { id: 'history.redo' })).toMatchObject({ status: 'committed' });
    await mcp.call('paint_wait_settled');
    expect(await mcp.call('paint_document_hash')).toBe(painted);

    const tape = await mcp.call<{ path: string; inputs: number }>('paint_export_intents', {
      path: testInfo.outputPath('mcp.paint-intents.json')
    });
    expect(tape.inputs).toBeGreaterThan(0);
    expect(await mcp.call('paint_dispatch', { id: 'history.undo' })).toMatchObject({ status: 'committed', requestId: expect.any(String) });
    const replay = await mcp.call<{ documentHash: string }>('paint_replay', { path: tape.path });
    expect(replay.documentHash).toBe(painted);
    expect(await mcp.call('paint_document_hash')).toBe(baseline);
    await mcp.call('paint_replay', { path: tape.path, apply: true });
    expect(await mcp.call('paint_document_hash')).toBe(painted);

    const trace = await mcp.call<{ commands: unknown[] }>('paint_trace', {});
    expect(trace.commands).toEqual(expect.any(Array));
    await paint.assertNoUnexpectedErrors();
  } finally {
    await mcp.close();
  }
});

test('MCP lists the introspected operators and round-trips live properties through their setters', async ({ paint, baseURL }) => {
  await paint.goto();
  const mcp = await connectMcp(baseURL);
  try {
    const introspect = fileURLToPath(new URL('../../scripts/paint-introspect.mjs', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [introspect], { timeout: 60_000 });
    const { operators: definitions, properties: propertyFacts } = JSON.parse(stdout) as {
      operators: { id: string }[];
      properties: ReturnType<PaintDebugApi['listProperties']>;
    };
    const live = await mcp.call<ReturnType<PaintDebugApi['listProperties']>>('paint_properties');
    const identity = ({ key, path, capabilities, schema, writeOperator }: (typeof live)[number]) =>
      ({ key, path, capabilities, schema, writeOperator });
    expect(live.map(identity)).toEqual(propertyFacts.map(identity));
    const operators = await mcp.call<ReturnType<PaintDebugApi['listOperators']>>('paint_list_operators');
    expect(operators.map(({ id }) => id)).toEqual(definitions.map(({ id }) => id));
    const operator = (id: string) => operators.find((definition) => definition.id === id);
    expect(operator('layer.add')).toMatchObject({ paramsOptional: true });
    expect(operator('layer.duplicate')).toMatchObject({ paramsOptional: true });
    expect(operator('history.undo')).toMatchObject({
      paramsOptional: true, params: { type: 'object', properties: {}, additionalProperties: false }
    });
    expect(operator('tool.choose')).toMatchObject({ paramsOptional: false });
    expect(operator('tool.choose')?.params).not.toHaveProperty('additionalProperties');
    expect(operator('file.placeImage')).toMatchObject({
      hostOnly: true, params: { properties: { file: { not: {} } } }
    });
    expect(operator('file.import')).not.toHaveProperty('hostOnly');
    expect(await mcp.call('paint_dispatch', { id: 'history.undo', params: {} })).toMatchObject({ status: 'noop' });

    await mcp.call('paint_dispatch', { id: 'layer.action', params: { type: 'add' } });
    const { activeId: layerId } = await mcp.call<PaintDebugState>('paint_wait_settled');
    const key = `layer[${layerId}].opacity`;
    const path = { kind: 'layer', layerId, field: 'opacity' };
    const list = (filter: NonNullable<Parameters<PaintDebugApi['listProperties']>[0]>) =>
      mcp.call<ReturnType<PaintDebugApi['listProperties']>>('paint_properties', filter);
    const layer = await list({ layerId });
    expect(layer).toHaveLength(7);
    expect(layer).toEqual(expect.arrayContaining([expect.objectContaining({ key, path, value: 1, writeOperator: 'layer.action' })]));
    expect(await list({ layerId, keys: ['brush.size', key] })).toEqual([layer.find((entry) => entry.key === key)]);

    expect(await mcp.toolResult('paint_set_property', { key, value: -1 })).toMatchObject({
      isError: true, value: { status: 'refused', code: 'invalid-params', requestId: expect.any(String) }
    });
    expect(await mcp.toolResult('paint_dispatch', { id: 'tool.choose', params: { tool: 'unknown' } })).toMatchObject({
      isError: true, value: { status: 'refused', code: 'invalid-params', requestId: expect.any(String) }
    });
    expect(await mcp.toolResult('paint_set_property', { key: 'view.zoom', value: 2 })).toMatchObject({
      isError: true, value: { status: 'refused', code: 'disabled', requestId: expect.any(String) }
    });
    expect(await mcp.call('paint_set_property', { key: 'brush.size', value: 37 })).toMatchObject({ status: 'committed' });
    const write = await mcp.call<{ requestId: string }>('paint_set_property', { path, value: 0.437 });
    expect(write).toMatchObject({
      status: 'committed', requestId: expect.any(String), key, path,
      capabilities: { requiresTarget: false, writable: true }
    });
    await mcp.call('paint_wait_settled');
    expect(await list({ keys: ['brush.size', key] })).toMatchObject([
      { key: 'brush.size', value: 37 }, { key, value: 0.437, scope: { kind: 'layerId', layerId } }
    ]);

    const unchanged = await mcp.call('paint_set_property', { key, value: 0.437 });
    expect(unchanged).toMatchObject({ status: 'noop', requestId: expect.any(String) });
    const trace = await mcp.call<PaintTrace>('paint_trace');
    expect(trace.operators.filter(({ id, params }) => id === 'layer.action' && (params as { type?: string })?.type === 'update'))
      .toMatchObject([
        { id: 'layer.action', source: 'debug', status: 'committed', requestId: write.requestId,
          params: { type: 'update', id: layerId, patch: { opacity: 0.437 } } },
        { id: 'layer.action', source: 'debug', status: 'noop' }
      ]);
    expect(trace.operators).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'brush.setSize', source: 'debug', status: 'committed', params: { size: 37 } })
    ]));

    await mcp.call('paint_dispatch', { id: 'history.undo' });
    await mcp.call('paint_wait_settled');
    expect(await list({ keys: [key] })).toMatchObject([{ key, value: 1 }]);
    await mcp.call('paint_dispatch', { id: 'layer.action', params: { type: 'delete', id: layerId } });
    await mcp.call('paint_wait_settled');
    expect(await list({ layerId })).toEqual([]);
    expect(await list({ keys: [key] })).toEqual([]);
    expect(await mcp.toolResult('paint_set_property', { key, value: 0.5 })).toMatchObject({
      isError: true,
      value: {
        status: 'refused', code: 'missing-target', reason: `Layer ${layerId} does not exist.`, requestId: expect.any(String)
      }
    });
    await paint.assertNoUnexpectedErrors();
  } finally {
    await mcp.close();
  }
});

test('reads LEGO parts, hit-tests a part, and opens the catalog through MCP', async ({ paint, baseURL }) => {
  await paint.goto();
  const mcp = await connectMcp(baseURL);
  try {
    const [session] = await mcp.call<Session[]>('paint_sessions');
    const options = { sessionId: session!.sessionId };
    const state = await mcp.call<LegoUiState>('paint_ui_state', options);
    const part = state.parts.find((entry) => entry.visible && entry.rect);
    expect(part?.rect).toMatchObject({ left: expect.any(Number), top: expect.any(Number) });
    const { left, top, width, height } = part!.rect!;
    const hit = await mcp.call<LegoUiHitTestResult>('paint_ui_hit_test', {
      ...options, x: left + width / 2, y: top + height / 2
    });
    const tile = state.nodes.find((node) => node.nodeKind === 'part' && node.meta.partId === part!.id);
    expect(tile).toMatchObject({ parentId: `panel:${part!.panelId}`, name: part!.label });
    expect(hit).toMatchObject({ hit: true, target: 'part', partId: part!.id, nodeId: tile!.id });

    const opened = await mcp.call<LegoUiActionResult>('paint_ui_act', {
      ...options, action: { type: 'openOverlay', overlay: 'catalog' }
    });
    expect(opened.ok).toBe(true);
    const after = await mcp.call<LegoUiState>('paint_ui_state', options);
    expect(after.overlays).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'catalog' })]));
    const catalog = after.nodes.find((node) => node.meta.overlay === 'catalog')!;
    expect(catalog.actions).toContain('close');
    const closed = await mcp.call<LegoUiActionResult>('paint_ui_act', {
      ...options, action: { type: 'invoke', nodeId: catalog.id, op: 'close' }
    });
    expect(closed.ok && closed.state.nodes.some((node) => node.id === catalog.id)).toBe(false);
    expect(closed.ok).toBe(true);
    const refusal = await mcp.toolResult('paint_ui_act', { ...options, action: { type: 'not-an-action' } });
    expect(refusal).toMatchObject({ isError: true, value: { ok: false, error: { code: expect.any(String), message: expect.any(String) } } });
  } finally {
    await mcp.close();
  }
});

test('exports and reloads the painted document and reports its receipt, tile hashes, and execution mode', async ({ paint, baseURL }, testInfo) => {
  const opened = await paint.goto();
  const mcp = await connectMcp(baseURL);
  try {
    expect(await mcp.call('paint_execution_mode')).toBe('worker');
    const before = await mcp.call<string>('paint_document_hash');
    const beforeTiles = await mcp.call('paint_layer_tile_hashes');
    await drawCenterStroke(mcp, opened.canvas);
    await mcp.call('paint_wait_settled');
    const painted = await mcp.call<string>('paint_document_hash');
    expect(painted).not.toBe(before);
    expect(await mcp.call('paint_layer_tile_hashes')).not.toEqual(beforeTiles);
    expect(await mcp.call('paint_last_receipt')).toMatchObject({
      kind: 'stroke', status: 'committed', dirtyLayers: [opened.activeId], documentHash: painted
    });

    const path = join(testInfo.outputPath('devtools'), 'drawing.paint');
    const saved = await mcp.call<{ path: string; size: number; documentHash: string }>('paint_export_file', { path });
    expect(saved).toEqual({ path, size: (await stat(path)).size, documentHash: painted });
    expect(saved.size).toBeGreaterThan(0);
    await mcp.call('paint_dispatch', { id: 'history.undo' });
    await mcp.call('paint_wait_settled');
    expect(await mcp.call('paint_document_hash')).toBe(before);

    expect(await mcp.call('paint_load_file', { path })).toEqual({ path, size: saved.size });
    expect(await mcp.call('paint_document_hash')).toBe(painted);
  } finally {
    await mcp.close();
  }
});

test('captures GPU canvas pixels and diffs a stroke against the blank canvas', async ({ paint, baseURL }, testInfo) => {
  const opened = await paint.goto();
  const mcp = await connectMcp(baseURL);
  const outputDir = testInfo.outputPath('devtools');
  try {
    const blank = await mcp.call<Capture>('paint_screenshot', { outputDir });
    const { width, height } = opened.canvas;
    const rect = { x: Math.round(blank.width / 2) - 2, y: Math.round(blank.height / 2) - 2, width: 4, height: 4 };
    expect(await mcp.call('paint_read_composed', { rect })).toMatchObject({ ...rect, nonZero: 0 });

    await drawCenterStroke(mcp, { width, height });
    await mcp.call('paint_wait_settled');
    const composed = await mcp.call<{ nonZero: number }>('paint_read_composed', { rect });
    expect(composed.nonZero).toBeGreaterThan(0);
    const captured = await mcp.call<Capture>('paint_screenshot', { outputDir });
    expect(captured).toMatchObject({ width: blank.width, height: blank.height });
    expect(captured.hash).not.toBe(blank.hash);
    const composition = await mcp.call<Capture>('paint_screenshot', { target: 'composed', outputDir });
    expect(composition).toMatchObject({ width: blank.width, height: blank.height });
    expect(composition.hash).not.toBe(captured.hash);
    const layer = await mcp.call<Capture>('paint_screenshot', { target: 'layer', layerId: opened.activeId, outputDir });
    expect(layer.width).toBeGreaterThan(60);
    expect(layer.width).toBeLessThan(composition.width);

    const diff = await mcp.call<{
      diffPath: string; expectedPath: string; actualPath: string; mismatchRatio: number; mismatchedPixels: number;
      bbox: { x: number; y: number; width: number; height: number };
    }>('paint_visual_diff', { expectedPath: blank.path, outputDir, threshold: 2 });
    const left = blank.width * (0.5 - 40 / width);
    const right = blank.width * (0.5 + 40 / width);
    expect(diff.bbox.x).toBeLessThanOrEqual(left + 2);
    expect(diff.bbox.x).toBeGreaterThan(left - 35);
    expect(diff.bbox.x + diff.bbox.width).toBeGreaterThanOrEqual(right - 2);
    expect(diff.bbox.x + diff.bbox.width).toBeLessThan(right + 35);
    expect(diff.bbox.y).toBeLessThan(blank.height / 2);
    expect(diff.bbox.y + diff.bbox.height).toBeGreaterThan(blank.height / 2);
    expect(diff.bbox.height).toBeLessThan(70);
    expect(diff.mismatchedPixels).toBeGreaterThan(0);
    expect(diff.mismatchRatio).toBeLessThan(0.02);
    for (const path of [diff.expectedPath, diff.actualPath, diff.diffPath]) {
      expect((await stat(path)).size).toBeGreaterThan(8);
    }
  } finally {
    await mcp.close();
  }
});

test('reports real viewport pass resources and timestamps when the GPU can measure them', async ({ paint, baseURL }, testInfo) => {
  const { canvas } = await paint.goto();
  const mcp = await connectMcp(baseURL);
  try {
    const timestampQueries = await paint.page.evaluate(async () => (await navigator.gpu.requestAdapter())!.features.has('timestamp-query'));
    await expect.poll(() => mcp.call('paint_telemetry')).toMatchObject({
      gpuBytes: expect.any(Number), residentTiles: expect.any(Number), debugSequence: expect.any(Number)
    });
    const graph = () => mcp.call<RenderGraphSnapshot>('paint_render_graph');
    await expect.poll(async () => {
      const snapshot = await graph();
      // The first call arms graph building and may answer { pending: true } before a frame has presented.
      return snapshot?.passes?.find((pass) => pass.name === 'present-viewport');
    }).toMatchObject({ name: 'present-viewport', inputs: ['composed'], outputs: ['swapchain'], cpuMs: expect.any(Number) });

    const snapshot = await graph();
    expect(snapshot.frame).toBeGreaterThan(0);
    expect(snapshot.timingsAvailable).toBe(timestampQueries);
    if (snapshot.timingsAvailable) {
      const { mouse } = paint.page;
      const x = canvas.width / 2;
      const y = canvas.height / 2;
      let offset = -80;
      await mouse.move(x + offset, y);
      await mouse.down();
      try {
        await expect.poll(async () => {
          offset = offset >= 80 ? -80 : offset + 10;
          await mouse.move(x + offset, y + offset / 4);
          const current = await graph();
          const drawing = (await mcp.call<PaintDebugState>('paint_state')).queue.drawing;
          return drawing && !current.pending && current.gpuFrame !== null &&
            current.gpuFrame > snapshot.frame && current.gpuFrame <= current.frame &&
            current.gpuPasses?.some((pass) => pass.gpuMs !== null);
        }).toBe(true);
      } finally {
        await mouse.up();
      }
    }

    await mcp.call('paint_screenshot', { outputDir: testInfo.outputPath('devtools') });
    const captured = await graph();
    const present = captured.passes.findIndex((pass) => pass.name === 'present-viewport');
    const copy = captured.passes.findIndex((pass) => pass.name === 'copy-presented-pixels');
    expect(present).toBeGreaterThanOrEqual(0);
    expect(copy).toBeGreaterThan(present);
    expect(captured.passes[copy]).toMatchObject({ inputs: ['swapchain'], outputs: ['capture'] });
  } finally {
    await mcp.close();
  }
});

test('captures console, window, Solid, and renderer failures in the MCP trace', async ({ browser, baseURL }, testInfo) => {
  // This page deliberately emits errors. Keep it independent of the fixture's unexpected-error assertions.
  const page = await browser.newPage({ baseURL });
  try {
    await observePaintPage(page, testInfo);
    await page.goto('/');
    await page.waitForFunction(() => window.__paintDebug?.getState().ready);
    const mcp = await connectMcp(baseURL);
    try {
      await mcp.call('paint_trace', { clear: true });
      await page.evaluate(() => {
        console.error(new Error('mcp-console-error'));
        console.error(new Error('mcp-console-error'));
        console.warn('mcp-console-warn');
        console.warn('STRICT_READ_UNTRACKED mcp-solid-warning');
        setTimeout(() => { throw new Error('mcp-window-error'); }, 0);
        void Promise.reject(new Error('mcp-unhandled-rejection'));
      });
      await expect.poll(() => mcp.call<Trace>('paint_trace')).toMatchObject({
        errors: expect.arrayContaining([
          diagnostic('console.error', 'mcp-console-error', 2), diagnostic('window.error', 'mcp-window-error'),
          diagnostic('unhandledrejection', 'mcp-unhandled-rejection')
        ]),
        warnings: expect.arrayContaining([
          expect.objectContaining({ source: 'console.warn', message: 'mcp-console-warn', count: 1, stack: null }),
          expect.objectContaining({ source: 'solid-strict-read', message: expect.stringContaining('mcp-solid-warning') })
        ])
      });

      await mcp.call('paint_inject_fault', { fault: 'renderer-error' });
      const trace = await mcp.call<Trace>('paint_trace');
      expect(trace.errors.map(({ message }) => message).join('\n')).not.toMatch(/mcp-console-warn|mcp-solid-warning/);
      expect(trace.gpuErrors).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'webgpu', code: 'validation' })
      ]));

      await page.close();
      await expect.poll(() => mcp.call('paint_trace', { breadcrumbsOnly: true, sessionId: trace.sessionId })).toMatchObject({
        sessionId: trace.sessionId, disconnectedAt: expect.any(Number),
        breadcrumbs: expect.arrayContaining([
          expect.objectContaining({ kind: 'error', detail: expect.stringContaining('mcp-console-error'), connectionGeneration: 1 })
        ])
      });
    } finally {
      await mcp.close();
    }
  } finally {
    await page.close();
  }
});

test('requires a sessionId when two tabs are connected', async ({ paint, baseURL }) => {
  await paint.goto();
  const mcp = await connectMcp(baseURL);
  try {
    const [worker] = await mcp.call<Session[]>('paint_sessions');
    expect(worker).toMatchObject({ executionMode: 'worker', visibility: 'visible', title: expect.any(String) });
    expect(await mcp.call('paint_execution_mode')).toBe('worker');
    const second = await paint.newIsolatedPage();
    await second.goto('main');
    await expect.poll(async () => (await mcp.call<Session[]>('paint_sessions')).length).toBe(2);
    const sessions = await mcp.call<Session[]>('paint_sessions');
    const main = sessions.find((session) => session.executionMode === 'main')!;
    expect(main.url).toContain('paintThread=main');
    expect(main.lastSeen).toBeGreaterThanOrEqual(main.connectedAt);

    const missing = await mcp.toolResult('paint_state');
    expect(missing).toMatchObject({ isError: true, value: { code: 'ambiguous-session', error: expect.stringContaining(worker!.sessionId) } });
    expect(JSON.stringify(missing.value)).toContain(main.sessionId);
    expect(await mcp.call('paint_execution_mode', { sessionId: main.sessionId })).toBe('main');
    expect(await mcp.call('paint_execution_mode', { sessionId: worker!.sessionId })).toBe('worker');
  } finally {
    await mcp.close();
  }
});

test('streams breadcrumbs through the binding and bridge while page RPCs are hung', async ({ browser, baseURL }, testInfo) => {
  const page = await browser.newPage({ baseURL });
  const bound: PaintBreadcrumb[] = [];
  let mcp: Awaited<ReturnType<typeof connectMcp>> | undefined;
  try {
    await observePaintPage(page, testInfo, (event) => { bound.push(event); });
    await page.goto('/');
    await page.waitForFunction(() => window.__paintDebug?.getState().ready);
    const opened = await page.evaluate(() => window.__paintDebug!.waitSettled());
    mcp = await connectMcp(baseURL);
    await drawCenterStroke(mcp, opened.canvas);
    await mcp.call('paint_wait_settled');
    await expect.poll(() => bound.map((event) => event.kind)).toEqual(expect.arrayContaining(['request', 'reply', 'receipt', 'frame', 'phase']));
    const previousSeq = bound.at(-1)!.seq;

    // Native injected faults reply or recover. Hold the page RPC open after a real engine query completes.
    await page.evaluate(() => {
      const api = window.__paintDebug!;
      const hash = api.getDocumentHash;
      api.getDocumentHash = async () => {
        await hash();
        return new Promise<string>(() => {});
      };
    });
    const timedOut = mcp.toolResult('paint_document_hash', { timeoutMs: 5_000 });
    await expect.poll(() => bound.find((event) => event.seq > previousSeq && event.detail === 'document-hash')).toMatchObject({
      kind: 'request', requestId: expect.any(String), generation: expect.any(Number)
    });
    const request = bound.find((event) => event.seq > previousSeq && event.detail === 'document-hash')!;
    const routedRequest = expect.objectContaining({ ...request, connectionGeneration: expect.any(Number) });
    await expect.poll(async () => (await mcp!.call<Trace>('paint_trace', { breadcrumbsOnly: true })).breadcrumbs).toEqual(
      expect.arrayContaining([routedRequest, expect.objectContaining({ kind: 'reply', requestId: request.requestId })])
    );

    // Block the real trace reply at the WebSocket boundary, leaving the fixture's direct page trace usable.
    await page.evaluate(() => {
      const original = window.WebSocket.prototype.send;
      window.WebSocket.prototype.send = function (data) {
        if (this.url.endsWith('/__paint_devtools_ws') && typeof data === 'string' && data.includes('"type":"tab.result"')) {
          return;
        }
        original.call(this, data);
      };
    });
    expect(await mcp.toolResult('paint_trace', { timeoutMs: 150 })).toMatchObject({
      isError: true, value: {
        code: 'timeout', error: expect.stringContaining('getTrace'), breadcrumbs: expect.arrayContaining([routedRequest])
      }
    });
    expect(await timedOut).toMatchObject({ isError: true, value: {
      code: 'timeout', error: expect.stringContaining('getDocumentHash'), breadcrumbs: expect.arrayContaining([routedRequest])
    } });
  } finally {
    await mcp?.close();
    await page.close();
  }
});

function diagnostic(source: PaintTraceError['source'], message: string, count = 1) {
  return expect.objectContaining({ source, message: expect.stringContaining(message), count, time: expect.any(Number), stack: expect.any(String) });
}

function drawCenterStroke(mcp: ReturnType<typeof startDevtoolsMcp>, { width, height }: PaintDebugState['canvas']) {
  return mcp.call('paint_synth_stroke', { stroke: { points: [-40, 0, 40].map((dx, i) => ({
    x: width / 2 + dx, y: height / 2, time: i * 50, pressure: 1
  })) } });
}

async function connectMcp(baseURL: string | undefined) {
  if (!baseURL) {
    throw new Error('Playwright baseURL is required.');
  }

  const mcp = startDevtoolsMcp(baseURL);
  try {
    await mcp.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'paint-e2e', version: '0' } });
    mcp.notify('notifications/initialized');
    await expect.poll(async () => (await mcp.call<Session[]>('paint_sessions')).length).toBeGreaterThan(0);
    return mcp;
  } catch (error) {
    await mcp.close();
    throw error;
  }
}

test('rejects an unauthenticated client and a tab from the wrong origin', async ({ baseURL }) => {
  if (!baseURL) {
    throw new Error('Playwright baseURL is required.');
  }

  const url = socketUrl(baseURL);
  const unauthenticated = await rejectedSocket(url);
  expect(unauthenticated.status).toBe(403);
  expect(unauthenticated.body).toMatch(/token|Origin/);

  const wrongOrigin = await rejectedSocket(url, 'https://evil.example');
  expect(wrongOrigin.status).toBe(403);
  expect(wrongOrigin.body).toMatch(/Origin/);
});

function socketUrl(baseURL: string) {
  const parsed = new URL(baseURL);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = paintDevtoolsSocketPath;
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function rejectedSocket(url: string, origin?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 5_000, origin });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for the DevTools upgrade to be rejected.'));
    }, 5_000);
    ws.on('error', () => {
      // unexpected-response carries the HTTP status.
    });
    ws.on('unexpected-response', (_request, response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    ws.on('open', () => {
      clearTimeout(timer);
      ws.terminate();
      reject(new Error('DevTools upgrade opened.'));
    });
  });
}

function startDevtoolsMcp(url: string) {
  const child = spawn(process.execPath, [script, '--url', url], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const stderr: string[] = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => stderr.push(chunk));
  const lines = createInterface({ input: child.stdout });
  let nextId = 0;
  const pending = new Map<number, (message: RpcResponse) => void>();

  lines.on('line', (line) => {
    const trimmed = line.trim();

    if (!trimmed) {
      return;
    }

    const message = JSON.parse(trimmed) as RpcResponse;
    const resolve = pending.get(message.id);

    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  });

  return { request, notify, call, toolResult, close };

  function notify(method: string, params?: unknown) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })}\n`);
  }

  function request<Result>(method: string, params?: unknown, timeoutMs = 60_000) {
    const id = ++nextId;
    const payload = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };

    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(withStderr(`MCP ${method} timed out.`)));
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);

        if (message.error) {
          reject(new Error(withStderr(message.error.message)));
          return;
        }

        resolve(message.result as Result);
      });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async function call<Result>(name: string, args: Record<string, unknown> = {}, timeoutMs = 60_000) {
    const { isError, value, text } = await toolResult(name, args, timeoutMs);
    if (isError) {
      const message = value && typeof value === 'object' && 'error' in value ? String(value.error) : text;
      throw new Error(withStderr(message));
    }

    return value as Result;
  }

  async function toolResult(name: string, args: Record<string, unknown> = {}, timeoutMs = 60_000) {
    const result = await request<{ content?: { text: string }[]; isError?: boolean }>(
      'tools/call', { name, arguments: args }, timeoutMs
    );
    const text = result.content?.[0]?.text ?? '';
    return { isError: result.isError, value: JSON.parse(text) as unknown, text };
  }

  async function close() {
    lines.close();

    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
  }

  function withStderr(message: string) {
    const log = stderr.join('').trim();
    return log ? `${message}\n${log}` : message;
  }
}

type RpcResponse = { id: number; result: unknown; error?: { message: string } };
