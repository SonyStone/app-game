import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  buildFailureBundle,
  gremlinStartDocumentFile,
  parseFailureBundle,
  replayGremlinBundle,
  runGremlinSequence,
  runGremlinSession,
  shrinkGremlinFailure,
  type GremlinAction,
  type GremlinBrushEngineSpec,
  type GremlinCanvasOffset,
  type GremlinDispatchOutcome,
  type GremlinRecordingEnvironment,
  type GremlinStrokeAction,
  type GremlinStrokeOutcome,
  type GremlinTarget,
  type GremlinTargetState
} from '@app-game/paint-core/fuzz/index';
import { writeArchive } from '@app-game/paint-core/paintbrush/archive';
import { assetId, encodePng } from '@app-game/paint-core/paintbrush/asset';
import { TILE_BYTES } from '@app-game/paint-core/tilePixels';
import type { PaintTraceError } from '../../src/features/debug/paintTrace';
import { expect, test, type PaintPage } from './support/fixtures';
import { prepareRecordingReplay, readRecording } from './support/recordingReplay';

const gremlinSeeds = [1001, 2002] as const;

for (const seed of gremlinSeeds) {
  test(`gremlin fuzzer preserves all invariants on GPU (seed=${seed})`, async ({ paint }) => {
    await paint.goto('worker');
    const setup = await setupBrowserEngines(paint);
    const target = await createBrowserGremlinTarget(paint, setup.presets);
    const canvas = await paint.page.evaluate(() => window.__paintDebug!.getState().canvas);

    const result = await runGremlinSession(target, {
      seed,
      steps: 30,
      engines: setup.engines,
      canvas,
      strokeProbability: 0.45,
      includeFaults: true,
      faultProbability: 0.06,
      requireNonZeroUndo: true,
      budget: {
        maxTiles: 256,
        maxTileBytes: 256 * TILE_BYTES,
        maxGpuBytes: 256 * 1024 * 1024
      }
    });

    console.info(
      `[gremlin gpu seed=${seed}] undo=${result.undoSteps} strokes=${JSON.stringify(result.strokeStats)} gpuBytes=${result.memory.gpuBytes} hash=${result.documentHash}`
    );

    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.actions).toHaveLength(30);
    expect(result.undoSteps).toBeGreaterThan(0);
    expect(result.redoSteps).toBe(result.undoSteps);
    expect(result.strokeStats.byEngine.round ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.byEngine.abr ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.byEngine.ribbon ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.sampledAbrStrokes).toBe(result.strokeStats.byEngine.abr);
    expect(result.strokeStats.unappliedSettingsStrokes).toBe(0);
    expect(result.memory.gpuBytes).toBeGreaterThan(0);
    expect(result.documentHash).toMatch(/^[0-9a-f]{16}$/);
    await paint.assertNoUnexpectedErrors();
  });
}

test('gremlin shrinker minimizes a real product-level fault with all invariants on and replays the bundle', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  await paint.goto('worker');
  const setup = await setupBrowserEngines(paint);
  const startDocument = await page.evaluate(() => window.__paintDebug!.exportPaintFile());
  const { environment, canvasOffset, canvasTarget } = await captureCanvasContext(paint);
  const canvas = await page.evaluate(() => window.__paintDebug!.getState().canvas);
  const center = { x: Math.round(canvas.width / 2), y: Math.round(canvas.height / 2) };

  const injectedFault: GremlinAction = { kind: 'fault', fault: 'storage-error' };
  const failingSequence: GremlinAction[] = [
    { kind: 'dispatch', id: 'brush.setSize', params: { size: 20 } },
    { kind: 'dispatch', id: 'layer.add' },
    {
      kind: 'stroke',
      engine: { id: 'round', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 40, y: center.y, pressure: 0.7, tiltX: 8, tiltY: -4, time: 0 },
        { x: center.x + 20, y: center.y + 10, pressure: 0.85, tiltX: 12, tiltY: -2, time: 20 }
      ]
    },
    { kind: 'dispatch', id: 'color.set', params: { color: '#1971c2' } },
    injectedFault,
    {
      kind: 'stroke',
      engine: { id: 'abr', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 10, y: center.y - 25, pressure: 0.8, tiltX: 0, tiltY: 0, time: 0 },
        { x: center.x + 35, y: center.y - 5, pressure: 0.9, tiltX: 5, tiltY: 5, time: 24 }
      ]
    },
    { kind: 'dispatch', id: 'layer.setBlend', params: { blend: 'multiply' } },
    { kind: 'dispatch', id: 'camera.toggleMirror' }
  ];

  const resetTarget = async () => {
    await resetEditorState(paint, startDocument);
    return createBrowserGremlinTarget(paint, setup.presets, { expectFaults: false });
  };

  const fullInvariantOptions = {
    checkUndoRedo: true,
    checkSaveReload: true,
    checkExportImport: true,
    budget: {
      maxTiles: 256,
      maxTileBytes: 256 * TILE_BYTES,
      maxGpuBytes: 256 * 1024 * 1024
    }
  };

  const shrunk = await shrinkGremlinFailure({
    seed: 9090,
    actions: failingSequence,
    createTarget: resetTarget,
    runOptions: fullInvariantOptions,
    shrinkOptions: { maxEvaluations: 32 },
    startDocument,
    canvasOffset,
    canvasTarget,
    environment,
    note: 'Real storage-error fault shrunk with all invariants enabled on WebGPU.'
  });

  expect(shrunk.shrink.reproduced).toBe(true);
  expect(shrunk.shrink.reduced).toBe(true);
  expect(shrunk.bundle.actions.sequence).toEqual([injectedFault]);
  expect(shrunk.bundle.actions.violations.some((violation) => violation.kind === 'trace-error')).toBe(true);
  expect(shrunk.bundle.errors.length).toBeGreaterThan(0);
  expect(shrunk.bundle.startDocument).toBe(startDocument);
  expect(shrunk.bundle.recording.files.document).toBe(gremlinStartDocumentFile);

  const bundleJson = JSON.stringify(shrunk.bundle, null, 2);
  const bundlePath = testInfo.outputPath('gremlin-failure-bundle.json');
  await writeFile(bundlePath, bundleJson, 'utf8');
  await testInfo.attach('gremlin-failure-bundle', { path: bundlePath, contentType: 'application/json' });

  const parsed = parseFailureBundle(bundleJson);
  expect(parsed.recording.version).toBe(1);
  expect(parsed.actions.version).toBe(1);
  expect(parsed.actions.originalLength).toBe(failingSequence.length);
  expect(parsed.documentHash).toMatch(/^[0-9a-f]{16}$/);
  expect(parsed.layerTileHashes).not.toBeNull();
  expect(parsed.pageErrors).toEqual([]);
  expect(parsed.consoleErrors).toEqual([]);

  // Dirty the canvas first so replayGremlinBundle proves it restores bundle.startDocument before replaying.
  await page.evaluate(async () => {
    const debug = window.__paintDebug!;
    await debug.dispatch('layer.add');
    await debug.waitSettled({ persisted: true });
    debug.clearTrace();
  });

  const replayTarget = await createBrowserGremlinTarget(paint, setup.presets, { expectFaults: false });
  const replayed = await replayGremlinBundle(replayTarget, parsed, fullInvariantOptions);
  expect(replayed.ok).toBe(false);
  expect(
    replayed.violations.some(
      (violation) => violation.kind === 'trace-error' && violation.message.includes(injectedStorageErrorMessage)
    )
  ).toBe(true);

  // Clear the intentionally unfiltered test trace before fixture teardown checks page hygiene.
  await page.evaluate(() => window.__paintDebug!.clearTrace());
  await paint.assertNoUnexpectedErrors();
});

test('emitted failure bundle recording replays faithfully through Phase 0 readRecording and replayRecording', async ({
  paint
}, testInfo) => {
  await paint.goto('worker');
  const setup = await setupBrowserEngines(paint);
  const startDocument = await paint.page.evaluate(() => window.__paintDebug!.exportPaintFile());
  const { environment, canvasOffset, canvasTarget } = await captureCanvasContext(paint);
  const canvas = await paint.page.evaluate(() => window.__paintDebug!.getState().canvas);
  const center = { x: Math.round(canvas.width / 2), y: Math.round(canvas.height / 2) };

  const strokeSequence: GremlinAction[] = [
    {
      kind: 'stroke',
      engine: { id: 'round', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 60, y: center.y - 20, pressure: 0.4, tiltX: 0, tiltY: 0, time: 0 },
        { x: center.x, y: center.y - 5, pressure: 0.85, tiltX: 0, tiltY: 0, time: 18 },
        { x: center.x + 55, y: center.y + 20, pressure: 0.6, tiltX: 0, tiltY: 0, time: 36 }
      ]
    },
    {
      kind: 'stroke',
      engine: { id: 'round', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 30, y: center.y + 40, pressure: 0.75, tiltX: 0, tiltY: 0, time: 0 },
        { x: center.x + 40, y: center.y - 30, pressure: 0.9, tiltX: 0, tiltY: 0, time: 20 }
      ]
    }
  ];

  const target = await createBrowserGremlinTarget(paint, setup.presets);
  const original = await runGremlinSequence(target, strokeSequence, {
    checkUndoRedo: false,
    checkSaveReload: false,
    checkExportImport: false
  });
  expect(original.ok).toBe(true);
  const expectedTileHashes = await paint.page.evaluate(() => window.__paintDebug!.getLayerTileHashes());

  const bundle = buildFailureBundle({
    seed: 5555,
    originalLength: strokeSequence.length,
    sequence: strokeSequence,
    violations: [],
    diagnostics: await target.diagnostics?.(),
    startDocument,
    canvasOffset,
    canvasTarget,
    environment,
    note: 'Gremlin stroke bundle verified via Phase 0 readRecording + replayRecording.'
  });

  // Materialize the bundle's embedded Phase 0 InputRecording and start.paint on disk and load with readRecording.
  const recordingDir = testInfo.outputPath('gremlin-phase0-recording');
  await mkdir(recordingDir, { recursive: true });
  await writeFile(`${recordingDir}/recording.json`, JSON.stringify(bundle.recording, null, 2), 'utf8');
  await writeFile(`${recordingDir}/${gremlinStartDocumentFile}`, Buffer.from(bundle.startDocument!, 'base64'));

  const take = await readRecording(pathToFileURL(`${recordingDir}/`));
  const replayPage = await paint.newIsolatedPage();
  await replayPage.goto('worker');
  const replay = await prepareRecordingReplay(replayPage, take);
  const replayed = await replay();

  expect(replayed.commandCount).toBeGreaterThan(0);
  expect(replayed.errors).toEqual({ pageErrors: [], consoleErrors: [], gpuErrors: [], traceErrors: [] });
  expect(replayed.documentHash).toBe(original.documentHash);
  expect(replayed.layerTileHashes).toEqual(expectedTileHashes);
});

type BrowserPresetMap = {
  readonly round: string;
  readonly abr: string;
  readonly ribbon: string;
};

/**
 * Imports genuine `.paintbrush` archives via `brush.importFile` for a sampled ABR brush and a custom-nib ribbon brush
 * (`nibAngle: 30, nibAspect: 0.25`), verifies all three engines are selectable in the live LEGO app, and returns the
 * engine catalog and preset map.
 */
async function setupBrowserEngines(paint: PaintPage): Promise<{
  readonly engines: GremlinBrushEngineSpec[];
  readonly presets: BrowserPresetMap;
}> {
  const abrArchiveBytes = Array.from(await buildSampledAbrArchive());
  const ribbonArchiveBytes = Array.from(
    buildRibbonArchive(customRibbonPresetId, customRibbonSettings.nibAngle, customRibbonSettings.nibAspect)
  );
  const presets = await paint.page.evaluate(
    async ({ abrBytes, abrId, ribbonBytes, ribbonId }) => {
      const debug = window.__paintDebug!;
      const chooseAndCheck = async (id: string) => {
        const outcome = await debug.dispatch('brush.choosePreset', { id });
        await debug.waitSettled({ persisted: false });
        return outcome.status === 'ok' && debug.getState().brush.id === id;
      };
      const ensureImported = async (id: string, bytes: number[]) => {
        if (await chooseAndCheck(id)) {
          return;
        }

        const file = new File([new Uint8Array(bytes)], `${id}.paintbrush`, { type: 'application/zip' });
        const imported = await debug.dispatch('brush.importFile', { file });
        if (imported.status !== 'ok') {
          throw new Error(`Failed to import preset "${id}": ${imported.status}`);
        }

        await debug.waitSettled({ persisted: false });
        if (!(await chooseAndCheck(id))) {
          throw new Error(`Imported preset "${id}" could not be selected.`);
        }
      };

      await ensureImported(abrId, abrBytes);
      await ensureImported(ribbonId, ribbonBytes);

      if (!(await chooseAndCheck('builtin:soft-round'))) {
        throw new Error('Built-in round preset "builtin:soft-round" could not be selected.');
      }

      await debug.waitSettled({ persisted: true });
      debug.clearTrace();
      return { round: 'builtin:soft-round', abr: abrId, ribbon: ribbonId } as const;
    },
    {
      abrBytes: abrArchiveBytes,
      abrId: sampledAbrPresetId,
      ribbonBytes: ribbonArchiveBytes,
      ribbonId: customRibbonPresetId
    }
  );

  return {
    presets,
    engines: [
      { id: 'round', settings: {}, weight: 3, maskCompatible: true, supportsEraser: true },
      { id: 'abr', settings: {}, weight: 3, maskCompatible: false, supportsEraser: true },
      { id: 'ribbon', settings: { ...customRibbonSettings }, weight: 3, maskCompatible: false, supportsEraser: true }
    ]
  };
}

/** Builds a valid `.paintbrush` archive for a ribbon preset with explicit `nibAngle` and `nibAspect` settings. */
function buildRibbonArchive(id: string, nibAngle: number, nibAspect: number): Uint8Array {
  const file = `brushes/${id}.json`;
  const manifest = JSON.stringify({
    format: 'paintbrush',
    version: [1, 0],
    minReader: [1, 0],
    brushes: [{ file }]
  });
  const doc = JSON.stringify({
    id,
    name: 'Gremlin Ribbon Nib',
    definition: {
      tool: 'brush',
      size: 28,
      tips: { round: { kind: 'round', hardness: 0.65 } },
      sequence: { order: 'cycle', tips: ['round'] },
      placement: { law: 'paint-distance-v1', spacing: 0.12 },
      transfer: { flow: 0.35, opacity: 1 },
      mixing: 'linear',
      extensions: {
        'paint.native-settings.v1': {
          impact: 'tool',
          value: {
            keys: ['engine', 'tool', 'hardness', 'spacing', 'size', 'opacity', 'flow', 'mixing'],
            engine: { id: 'ribbon', settings: { nibAngle, nibAspect } },
            hardness: 0.65,
            spacing: 0.12
          }
        }
      }
    }
  });
  return writeArchive(manifest, new Map([[file, doc]]));
}

/** Builds a minimal valid `.paintbrush` archive with a real 8×8 sampled R8 tip image. */
async function buildSampledAbrArchive(): Promise<Uint8Array> {
  const width = 8;
  const height = 8;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = Math.abs(x - 3.5);
      const dy = Math.abs(y - 3.5);
      const coverage = Math.max(0, 1 - (dx + dy) / 4.5);
      pixels[y * width + x] = Math.round(coverage * 255);
    }
  }

  const image = { width, height, pixels };
  const sha256 = await assetId(image);
  const file = 'brushes/gremlin-sampled-abr.json';
  const manifest = JSON.stringify({
    format: 'paintbrush',
    version: [1, 0],
    minReader: [1, 0],
    brushes: [{ file }]
  });
  const doc = JSON.stringify({
    id: sampledAbrPresetId,
    name: 'Gremlin Sampled ABR',
    resources: { tip: { format: 'r8', width, height, sha256 } },
    definition: {
      tool: 'brush',
      size: 24,
      tips: { tip: { kind: 'sampled', resource: 'tip', angleDeg: 0 } },
      sequence: { order: 'cycle', tips: ['tip'] },
      placement: { law: 'paint-distance-v1', spacing: 0.14 },
      transfer: { flow: 0.85, opacity: 1 },
      dynamics: []
    }
  });
  const png = encodePng(image);
  return writeArchive(manifest, new Map([[file, doc]]), new Map([[`assets/${sha256}.png`, png]]));
}

/** Captures viewport environment, canvas viewport offset, and `describeTarget`-compatible canvas selector. */
async function captureCanvasContext(paint: PaintPage): Promise<{
  readonly environment: GremlinRecordingEnvironment;
  readonly canvasOffset: GremlinCanvasOffset;
  readonly canvasTarget: string;
}> {
  return paint.page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const rect = canvas?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const rawLabel = canvas?.getAttribute('aria-label') ?? '';
    const truncated = rawLabel.length > 40 ? `${rawLabel.slice(0, 40)}…` : rawLabel;
    const canvasTarget = truncated ? `canvas[aria-label="${truncated}"]` : 'canvas';
    return {
      environment: {
        userAgent: navigator.userAgent,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        devicePixelRatio: window.devicePixelRatio,
        maxTouchPoints: navigator.maxTouchPoints,
        rawPointerUpdates: 'onpointerrawupdate' in window
      },
      canvasOffset: { left: rect.left, top: rect.top },
      canvasTarget
    };
  });
}

/** Restores the editor back to `startDocument` and baseline brush/camera/trace state. */
async function resetEditorState(paint: PaintPage, startDocument: string): Promise<void> {
  await paint.page.evaluate(async (base64) => {
    const debug = window.__paintDebug!;
    await debug.dispatch('session.cancel');
    await debug.loadPaintFile(base64);
    await debug.dispatch('tool.choose', { tool: 'brush' });
    await debug.dispatch('brush.choosePreset', { id: 'builtin:soft-round' });
    await debug.dispatch('camera.reset');
    await debug.waitSettled({ persisted: true });
    debug.clearTrace();
  }, startDocument);
}

type BrowserTargetOptions = {
  /**
   * When `true` (default), `fault('storage-error')` registers its exact expected trace rows (1 background error + 1
   * settle probe rejection per injection) and marks it expected on `paint`. Set `false` to leave injected faults
   * unfiltered so real invariant checks catch them.
   */
  readonly expectFaults?: boolean;
};

type ExpectedTraceRow = {
  readonly message: string;
  readonly background: boolean;
};

/** Wraps a live LEGO editor page behind the environment-agnostic {@link GremlinTarget} interface. */
async function createBrowserGremlinTarget(
  paint: PaintPage,
  presets: BrowserPresetMap,
  options: BrowserTargetOptions = {}
): Promise<GremlinTarget> {
  const { page } = paint;
  const expectFaults = options.expectFaults ?? true;
  let storageFaultArmed = false;
  let hasClipboard = false;
  let lastMutationDirty = false;
  let expectedTraceRows: ExpectedTraceRow[] = [];
  const archivedCommands: unknown[] = [];
  const archivedEvents: unknown[] = [];
  const archivedGpuErrors: PaintTraceError[] = [];
  const archivedUnexpectedTraceErrors: PaintTraceError[] = [];
  const archivedRawErrors: PaintTraceError[] = [];

  // Subscribe telemetry at session start so gpuBytes samples are already flowing before memory checks run.
  const subscribeTelemetry = async () => {
    await page.evaluate(() => {
      window.__paintDebug?.getTelemetry();
    });
  };
  await subscribeTelemetry();

  const filterTraceErrors = (traceErrors: readonly PaintTraceError[]): PaintTraceError[] => {
    const remaining = [...expectedTraceRows];
    return traceErrors.filter((entry) => {
      const matchIndex = remaining.findIndex(
        (allowed) => entry.message === allowed.message && Boolean(entry.background) === allowed.background
      );
      if (matchIndex >= 0) {
        remaining.splice(matchIndex, 1);
        return false;
      }

      return true;
    });
  };

  const archiveCurrentTrace = async () => {
    const trace = await page.evaluate(() => window.__paintDebug!.getTrace());
    archivedCommands.push(...trace.commands);
    archivedEvents.push(...trace.events);
    archivedGpuErrors.push(...trace.gpuErrors);
    archivedRawErrors.push(...trace.errors);
    archivedUnexpectedTraceErrors.push(...filterTraceErrors(trace.errors));
  };

  const settle = async (persisted: boolean) => {
    if (persisted && storageFaultArmed && lastMutationDirty) {
      storageFaultArmed = false;
      lastMutationDirty = false;
      await page.evaluate(() => window.__paintDebug!.waitSettled({ persisted: false }));
      const rejected = await page.evaluate(async () => {
        try {
          await window.__paintDebug!.waitSettled({ persisted: true });
          return null;
        } catch (cause) {
          return cause instanceof Error ? cause.message : String(cause);
        }
      });
      if (!rejected || !rejected.includes(injectedStorageErrorMessage)) {
        throw new Error(`Expected injected storage failure, got: ${String(rejected)}`);
      }

      const recovered = await page.evaluate(() => window.__paintDebug!.waitSettled({ persisted: true }));
      if (recovered.saveState !== 'saved') {
        throw new Error(`Expected checkpoint recovery to reach saved state, got "${recovered.saveState}".`);
      }

      return;
    }

    await page.evaluate((needPersisted) => window.__paintDebug!.waitSettled({ persisted: needPersisted }), persisted);
    if (persisted) {
      lastMutationDirty = false;
    }
  };

  const readState = async (): Promise<GremlinTargetState> => {
    const snapshot = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const current = debug.getState();
      const operators = debug.listOperators();
      const tileHashes = await debug.getLayerTileHashes();
      const transformActive = operators.some((operator) => operator.id === 'transform.confirm' && operator.enabled);
      return { current, tileHashes, transformActive };
    });

    return {
      layers: snapshot.current.layers.map((layer) => ({
        id: layer.id,
        kind: layer.kind,
        visible: layer.visible,
        hasMask: layer.hasMask,
        hasPaint: Object.keys(snapshot.tileHashes[layer.id] ?? {}).length > 0
      })),
      activeId: snapshot.current.activeId,
      activeTarget: snapshot.current.activeTarget,
      activePaintable: snapshot.current.activePaintable,
      tool: snapshot.current.tool,
      transformActive: snapshot.transformActive,
      hasClipboard,
      canUndo: snapshot.current.canUndo,
      canRedo: snapshot.current.canRedo
    };
  };

  const listOperators = () => page.evaluate(() => window.__paintDebug!.listOperators());

  const dispatch = async (
    id: string,
    params?: unknown,
    meta?: { readonly layerIndex?: number }
  ): Promise<GremlinDispatchOutcome> => {
    const preflight = await page.evaluate(
      async ({ operatorId, rawParams, layerIndex, clipboardReady }) => {
        const debug = window.__paintDebug!;
        const state = debug.getState();
        const active = state.layers.find((layer) => layer.id === state.activeId);
        const operators = debug.listOperators();
        const transformActive = operators.some((op) => op.id === 'transform.confirm' && op.enabled);

        if (operatorId === 'layer.addMask' && active?.hasMask) {
          return { skip: true as const };
        }

        if (operatorId === 'layer.deleteMask' && !active?.hasMask) {
          return { skip: true as const };
        }

        if (operatorId === 'layer.applyMask' && (!active?.hasMask || active.kind !== 'raster')) {
          return { skip: true as const };
        }

        if (operatorId === 'layer.setBlend') {
          const blend = (rawParams as { blend?: string } | undefined)?.blend;
          if (blend === 'pass-through' && active?.kind !== 'group') {
            return { skip: true as const };
          }
        }

        if (
          (operatorId === 'selection.copy' ||
            operatorId === 'selection.cut' ||
            operatorId === 'selection.delete') &&
          !state.activePaintable
        ) {
          return { skip: true as const };
        }

        if (operatorId === 'selection.paste' && (!state.activePaintable || !clipboardReady)) {
          return { skip: true as const };
        }

        if (operatorId === 'transform.toggle') {
          if (transformActive) {
            return { skip: false as const, params: rawParams };
          }

          if (
            !state.activePaintable ||
            state.activeTarget !== 'layer' ||
            !active ||
            active.kind !== 'raster' ||
            active.hasMask
          ) {
            return { skip: true as const };
          }

          const hashes = await debug.getLayerTileHashes();
          if (Object.keys(hashes[active.id] ?? {}).length === 0) {
            return { skip: true as const };
          }
        }

        if (operatorId === 'layer.select' && layerIndex !== undefined) {
          const chosen = state.layers[layerIndex % state.layers.length];
          if (!chosen) {
            return { skip: true as const };
          }

          const requestedTarget = (rawParams as { target?: 'pixels' | 'mask' } | undefined)?.target;
          const resolvedTarget = requestedTarget === 'mask' && chosen.hasMask ? 'mask' : 'pixels';
          return { skip: false as const, params: { id: chosen.id, target: resolvedTarget } };
        }

        return { skip: false as const, params: rawParams };
      },
      { operatorId: id, rawParams: params, layerIndex: meta?.layerIndex, clipboardReady: hasClipboard }
    );

    if (preflight.skip) {
      return { status: 'disabled' };
    }

    const outcome = await page.evaluate(
      ({ operatorId, resolvedParams }) => window.__paintDebug!.dispatch(operatorId, resolvedParams),
      { operatorId: id, resolvedParams: preflight.params }
    );

    if (outcome.status === 'ok') {
      if (id === 'selection.copy' || id === 'selection.cut') {
        hasClipboard = true;
      }

      if (mutatesDocument(id)) {
        lastMutationDirty = true;
      }
    }

    await settle(storageFaultArmed && lastMutationDirty);
    return outcome;
  };

  const stroke = async (action: GremlinStrokeAction): Promise<GremlinStrokeOutcome> => {
    const presetId =
      action.engine.id === 'round'
        ? presets.round
        : action.engine.id === 'abr'
          ? presets.abr
          : action.engine.id === 'ribbon'
            ? presets.ribbon
            : undefined;
    if (!presetId) {
      return { applied: false, skippedReason: `Unsupported browser brush engine "${action.engine.id}".` };
    }

    if (action.points.length === 0) {
      return { applied: false, skippedReason: 'Stroke has no pointer samples.' };
    }

    const desiredTool = action.tool ?? 'brush';
    const observed = await page.evaluate(
      async ({ engineId, requestedSettings, preset, tool, points, pointerType }) => {
        const debug = window.__paintDebug!;
        const state = debug.getState();
        const transformActive = debug.listOperators().some((op) => op.id === 'transform.confirm' && op.enabled);
        if (!state.activePaintable || transformActive) {
          return { applied: false as const, skippedReason: 'Active target is not paintable.' };
        }

        if (state.activeTarget === 'mask' && engineId !== 'round') {
          return { applied: false as const, skippedReason: 'Mask painting requires the round engine.' };
        }

        const chosen = await debug.dispatch('brush.choosePreset', { id: preset });
        if (chosen.status !== 'ok') {
          return { applied: false as const, skippedReason: `brush.choosePreset(${preset}) returned ${chosen.status}.` };
        }

        if (tool === 'eraser') {
          const modeOutcome = await debug.dispatch('tool.setEraserMode', { mode: 'clear' });
          if (modeOutcome.status !== 'ok') {
            return {
              applied: false as const,
              skippedReason: `Engine "${engineId}" does not support clear-mode erasing (${modeOutcome.status}).`
            };
          }

          await debug.dispatch('tool.choose', { tool: 'eraser' });
        } else if (debug.getState().tool !== 'brush') {
          await debug.dispatch('tool.choose', { tool: 'brush' });
        }

        await debug.waitSettled({ persisted: false });
        const selectedPreset = debug.getState().brush.id;
        if (selectedPreset !== preset) {
          return {
            applied: false as const,
            skippedReason: `Requested preset "${preset}", but active preset remained "${selectedPreset}".`
          };
        }

        const beforeCommands = debug.getTrace().commands;
        const beforeSeq = beforeCommands.at(-1)?.sequence ?? 0;

        await debug.synthStroke({
          points: points.map((point) => ({ ...point })),
          pointerType,
          coordinates: 'canvas'
        });

        const afterCommands = debug.getTrace().commands;
        const beginCommand = [...afterCommands]
          .reverse()
          .find((entry) => entry.sequence > beforeSeq && entry.type === 'begin');
        if (!beginCommand) {
          return { applied: false as const, skippedReason: 'No engine begin command was recorded for stroke.' };
        }

        const beginBrush = beginCommand.details.brush as
          | {
              tool?: string;
              engine?: { id?: string; settings?: Record<string, unknown> } | null;
            }
          | undefined;
        const beginEngineId = beginBrush?.engine?.id;
        const actualEngine = beginEngineId === 'ribbon' ? 'ribbon' : beginEngineId === 'abr' ? 'abr' : 'round';
        const engineSettings = beginBrush?.engine?.settings ?? {};
        const tipId = typeof engineSettings.tipId === 'string' ? engineSettings.tipId : '';
        const sampledAbr = actualEngine === 'abr' && tipId.length > 0 && tipId !== 'paint-analytic-round';

        if (tool === 'eraser') {
          const erased =
            actualEngine === 'abr' ? engineSettings.blendMode === 'Cler' : beginBrush?.tool === 'eraser';
          if (!erased) {
            return {
              applied: false as const,
              skippedReason: `Eraser stroke on engine "${actualEngine}" did not configure erasing.`
            };
          }
        }

        if (engineId === 'abr' && !sampledAbr) {
          return {
            applied: false as const,
            skippedReason: `ABR stroke did not use a sampled tip texture (tipId="${tipId}").`
          };
        }

        // Check whether requested ribbon nib settings match the active preset (no ribbon settings editor operator yet).
        let settingsApplied = true;
        if (engineId === 'ribbon') {
          for (const [key, expectedValue] of Object.entries(requestedSettings)) {
            const actualValue = engineSettings[key];
            if (typeof expectedValue === 'number') {
              if (typeof actualValue !== 'number' || Math.abs(actualValue - expectedValue) > 1e-6) {
                settingsApplied = false;
              }
            } else if (actualValue !== expectedValue) {
              settingsApplied = false;
            }
          }
        }

        return {
          applied: true as const,
          actualEngine,
          presetId: selectedPreset,
          sampledAbr,
          settingsApplied
        };
      },
      {
        engineId: action.engine.id,
        requestedSettings: action.engine.settings,
        preset: presetId,
        tool: desiredTool,
        points: action.points,
        pointerType: action.pointerType ?? 'pen'
      }
    );

    if (!observed.applied) {
      return observed;
    }

    lastMutationDirty = true;
    await settle(storageFaultArmed);
    return observed;
  };

  const fault = async (kind: 'storage-error') => {
    if (expectFaults) {
      // One injected storage fault emits 1 background runtime error + 1 rejected settle probe row.
      expectedTraceRows.push(
        { message: injectedStorageErrorMessage, background: true },
        { message: injectedStorageErrorMessage, background: false }
      );
      paint.expectErrors([{ message: injectedStorageErrorMessage }]);
    }

    await page.evaluate((faultKind) => window.__paintDebug!.injectFault(faultKind), kind);
    storageFaultArmed = true;

    if (!expectFaults) {
      // Trigger the checkpoint immediately so the real unfiltered error lands in trace.errors, then recover cleanly.
      lastMutationDirty = true;
      await settle(true);
    }
  };

  const flushPendingFault = async () => {
    if (!storageFaultArmed) {
      return;
    }

    if (!lastMutationDirty) {
      const opacity = await page.evaluate(() => {
        const state = window.__paintDebug!.getState();
        const active = state.layers.find((layer) => layer.id === state.activeId);
        return active?.opacity ?? 1;
      });
      const toggled = opacity > 0.5 ? 0.5 : 1;
      await page.evaluate((next) => window.__paintDebug!.dispatch('layer.setOpacity', { opacity: next }), toggled);
      lastMutationDirty = true;
      await settle(true);
      await page.evaluate((prev) => window.__paintDebug!.dispatch('layer.setOpacity', { opacity: prev }), opacity);
      await settle(true);
      return;
    }

    await settle(true);
  };

  const closeActiveTransform = async () => {
    const closed = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const canCancel = debug.listOperators().some((op) => op.id === 'transform.cancel' && op.enabled);
      if (!canCancel) {
        return false;
      }

      await debug.dispatch('transform.cancel');
      return true;
    });
    if (closed) {
      await settle(false);
    }
  };

  const documentHash = async () => {
    await closeActiveTransform();
    await flushPendingFault();
    await settle(true);
    return page.evaluate(() => window.__paintDebug!.getDocumentHash());
  };

  const saveAndReload = async () => {
    await closeActiveTransform();
    await flushPendingFault();
    await settle(true);
    await archiveCurrentTrace();
    await page.reload();
    await paint.waitSettled({ persisted: true });
    storageFaultArmed = false;
    lastMutationDirty = false;
    expectedTraceRows = [];
    await subscribeTelemetry();
  };

  const exportAndImport = async () => {
    await closeActiveTransform();
    await flushPendingFault();
    await settle(true);
    await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const exported = await debug.exportPaintFile();
      await debug.loadPaintFile(exported);
    });
    await settle(true);
  };

  const loadStartDocument = async (base64: string) => {
    await resetEditorState(paint, base64);
    storageFaultArmed = false;
    lastMutationDirty = false;
    hasClipboard = false;
    expectedTraceRows = [];
    archivedCommands.length = 0;
    archivedEvents.length = 0;
    archivedGpuErrors.length = 0;
    archivedUnexpectedTraceErrors.length = 0;
    archivedRawErrors.length = 0;
    await subscribeTelemetry();
  };

  const undoAll = async () => {
    await closeActiveTransform();
    let steps = 0;
    while (steps < maxHistoryWalk) {
      const canUndo = await page.evaluate(() => window.__paintDebug!.getState().canUndo);
      if (!canUndo) {
        break;
      }

      await page.evaluate(() => window.__paintDebug!.dispatch('history.undo'));
      await settle(false);
      steps++;
    }

    await settle(true);
    return steps;
  };

  const redoAll = async (steps: number) => {
    let done = 0;
    while (done < steps) {
      const canRedo = await page.evaluate(() => window.__paintDebug!.getState().canRedo);
      if (!canRedo) {
        break;
      }

      await page.evaluate(() => window.__paintDebug!.dispatch('history.redo'));
      await settle(false);
      done++;
    }

    await settle(true);
    return done;
  };

  const errors = async () => {
    const trace = await page.evaluate(() => window.__paintDebug!.getTrace());
    const unexpectedTraceErrors = [...archivedUnexpectedTraceErrors, ...filterTraceErrors(trace.errors)];

    return {
      pageErrors: [...paint.pageErrors],
      consoleErrors: [...paint.consoleErrors],
      gpuErrors: [...archivedGpuErrors, ...trace.gpuErrors],
      traceErrors: unexpectedTraceErrors
    };
  };

  const memory = async () => {
    await subscribeTelemetry();
    // Condition-based poll waiting for a real WebGPU telemetry sample (no fixed sleeps).
    await page
      .waitForFunction(() => window.__paintDebug?.getTelemetry()?.gpuBytes !== undefined, undefined, {
        timeout: 5_000
      })
      .catch(() => undefined);

    const snapshot = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const tileHashes = await debug.getLayerTileHashes();
      const telemetry = debug.getTelemetry();
      return { tileHashes, gpuBytes: telemetry?.gpuBytes };
    });
    let tileCount = 0;
    for (const tiles of Object.values(snapshot.tileHashes)) {
      tileCount += Object.keys(tiles).length;
    }

    return {
      tileCount,
      tileBytes: tileCount * TILE_BYTES,
      ...(snapshot.gpuBytes !== undefined ? { gpuBytes: snapshot.gpuBytes } : {})
    };
  };

  const diagnostics = async () => {
    const snapshot = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const trace = debug.getTrace();
      const state = debug.getState();
      const [layerTileHashes, docHash] = await Promise.all([
        debug.getLayerTileHashes().catch(() => null),
        debug.getDocumentHash().catch(() => null)
      ]);
      return {
        commands: trace.commands,
        events: trace.events,
        gpuErrors: trace.gpuErrors,
        errors: trace.errors,
        state,
        layerTileHashes,
        documentHash: docHash
      };
    });

    return {
      commands: [...archivedCommands, ...snapshot.commands],
      events: [...archivedEvents, ...snapshot.events],
      gpuErrors: [...archivedGpuErrors, ...snapshot.gpuErrors],
      errors: [...archivedRawErrors, ...snapshot.errors],
      state: snapshot.state,
      layerTileHashes: snapshot.layerTileHashes,
      documentHash: snapshot.documentHash,
      pageErrors: [...paint.pageErrors],
      consoleErrors: [...paint.consoleErrors]
    };
  };

  return {
    listOperators,
    state: readState,
    dispatch,
    stroke,
    fault,
    documentHash,
    saveAndReload,
    exportAndImport,
    loadStartDocument,
    undoAll,
    redoAll,
    errors,
    memory,
    diagnostics
  };
}

function mutatesDocument(id: string): boolean {
  return (
    (id.startsWith('layer.') &&
      id !== 'layer.select' &&
      id !== 'layer.setMaskOverlay' &&
      id !== 'layer.setMaskPaint') ||
    id === 'history.undo' ||
    id === 'history.redo' ||
    id === 'selection.cut' ||
    id === 'selection.paste' ||
    id === 'selection.delete' ||
    id === 'transform.confirm'
  );
}

const sampledAbrPresetId = 'gremlin-sampled-abr';
const customRibbonPresetId = 'gremlin-ribbon-30-025';
const customRibbonSettings = { nibAngle: 30, nibAspect: 0.25 } as const;
const injectedStorageErrorMessage = 'Injected Paint storage write failure.';
const maxHistoryWalk = 512;
