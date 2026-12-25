import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  buildFailureBundle,
  generateGremlinSequence,
  gremlinStartDocumentFile,
  parseFailureBundle,
  replayGremlinBundle,
  runGremlinSequence,
  runGremlinSession,
  shrinkGremlinFailure,
  violationFingerprint,
  type GremlinAction,
  type GremlinBrushEngineSpec,
  type GremlinCanvasOffset,
  type GremlinDispatchOutcome,
  type GremlinRecordingEnvironment,
  type GremlinStrokeAction,
  type GremlinStrokeOutcome,
  type GremlinTarget,
  type GremlinTargetState
} from '@app-game/paint-core/testing/fuzz';
import { writeArchive } from '@app-game/paint-core/paintbrush/archive';
import { assetId, encodePng } from '@app-game/paint-core/paintbrush/asset';
import { TILE_BYTES } from '@app-game/paint-core/tilePixels';
import type { PaintTraceError } from '../../src/features/debug/paintTrace';
import { expect, test, type PaintPage } from './support/fixtures';
import { craftGremlinOperators, dispatchCraftGremlin, pictureMismatch, readPicture } from './support/craftGremlins';
import { prepareRecordingReplay, readRecording } from './support/recordingReplay';

const gremlinSeeds = [1001, 2002] as const;
/** Seeds of the craft sessions; PAINT_GREMLIN_SEEDS, separated by commas, searches others. */
const craftSeeds = process.env.PAINT_GREMLIN_SEEDS?.split(',').map(Number) ?? [3003, 4004];
// Opt into longer sessions with PAINT_GREMLIN_STEPS and Playwright's --timeout.
const gremlinSteps = Number(process.env.PAINT_GREMLIN_STEPS ?? 30);
if (!Number.isSafeInteger(gremlinSteps) || gremlinSteps < 30) {
  throw new Error('PAINT_GREMLIN_STEPS must be an integer of at least 30 to cover the standard session.');
}

test('a multi-chunk sampled ABR stroke replays from a warmed brush cache', async ({ paint }) => {
  await paint.goto('worker');
  const { presets } = await setupBrowserEngines(paint);
  const result = await paint.page.evaluate(async (preset) => {
    const debug = window.__paintDebug!;
    await debug.dispatch('brush.choosePreset', { id: preset });
    const { width, height } = debug.getState().canvas;
    const stroke = (y: number) => debug.synthStroke({ points: Array.from({ length: 65 }, (_, index) => ({
      x: width / 2 - 120 + index * 4, y, time: index * 3, pressure: 0.8
    })) });
    // Warm the sampled tip before starting so replay must restore the cache from the baseline.
    await stroke(height / 2 - 40);
    await debug.startIntents();
    await stroke(height / 2);
    await debug.waitSettled();
    const receipt = debug.getLastReceipt();
    const hash = await debug.getDocumentHash();
    const tape = await debug.exportIntents();
    const replay = await debug.replayIntents(tape);
    return { tape, hash, replay: replay.documentHash, solver: receipt?.stroke?.solverId };
  }, presets.abr);
  expect(result.solver).toBe('abr');
  expect(result.tape.header.progress?.length).toBeGreaterThan(0);
  const sampleInputs = new Set<number>();
  const batchSizes: number[] = [];
  let waitingSamples = 0;
  for (const entry of result.tape.body) {
    if (entry.kind === 'input' && entry.message && typeof entry.message === 'object' &&
        'type' in entry.message && entry.message.type === 'samples' &&
        'samples' in entry.message && Array.isArray(entry.message.samples)) {
      sampleInputs.add(entry.seq);
      waitingSamples += entry.message.samples.length;
    } else if (entry.kind === 'dispatch' && sampleInputs.has(entry.seq)) {
      batchSizes.push(waitingSamples);
      waitingSamples = 0;
    }
  }
  expect(Math.max(...batchSizes)).toBeGreaterThan(16);
  expect(result.tape.body).toEqual(expect.arrayContaining([expect.objectContaining({
    kind: 'input', message: expect.objectContaining({ type: 'begin' }),
    stroke: expect.objectContaining({ brushLod: expect.any(Number) })
  })]));
  expect(result.replay).toBe(result.hash);
});

for (const seed of gremlinSeeds) {
  test(`gremlin fuzzer preserves all invariants on GPU (seed=${seed})`, async ({ paint }, testInfo) => {
    await paint.goto('worker');
    await paint.page.evaluate((seed) => window.__paintDebug!.startIntents({ seed }), seed);
    const setup = await setupBrowserEngines(paint);
    const target = {
      ...await createBrowserGremlinTarget(paint, setup.presets),
      captureIntents: () => paint.page.evaluate(() => window.__paintDebug!.exportIntents())
    };
    const canvas = await paint.page.evaluate(() => window.__paintDebug!.getState().canvas);

    const result = await runGremlinSession(target, {
      seed,
      steps: gremlinSteps,
      engines: setup.engines,
      canvas,
      initialActions: setup.engines.flatMap((engine) =>
        generateGremlinSequence({ seed, length: 1, canvas, operators: [], engines: [engine] })
      ),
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
      `[gremlin gpu seed=${seed} steps=${gremlinSteps}] undo=${result.undoSteps} strokes=${JSON.stringify(result.strokeStats)} gpuBytes=${result.memory.gpuBytes} hash=${result.documentHash}`
    );

    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.actions).toHaveLength(gremlinSteps);
    expect(result.undoSteps).toBeGreaterThan(0);
    expect(result.redoSteps).toBe(result.undoSteps);
    expect(result.strokeStats.byEngine.round ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.byEngine.abr ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.byEngine.ribbon ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.bySolver.round ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.bySolver.abr ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.bySolver.ribbon ?? 0).toBeGreaterThan(0);
    expect(result.strokeStats.sampledAbrStrokes).toBe(result.strokeStats.bySolver.abr);
    expect(result.strokeStats.unappliedSettingsStrokes).toBe(0);
    expect(result.memory.gpuBytes).toBeGreaterThan(0);
    expect(result.documentHash).toMatch(/^[0-9a-f]{16}$/);
    expect(result.tape?.header.seed).toBe(seed);
    const tapePath = testInfo.outputPath('gremlin.paint-intents.json');
    await mkdir(testInfo.outputDir, { recursive: true });
    await writeFile(tapePath, JSON.stringify(result.tape));
    await testInfo.attach('gremlin intent tape', { path: tapePath, contentType: 'application/json' });
    const replay = await paint.page.evaluate((json) => window.__paintDebug!.replayIntents(JSON.parse(json)), JSON.stringify(result.tape));
    expect(replay.documentHash).toBe(result.documentHash);

    // Verify unknown engine IDs fail strictly rather than mapping to the round solver.
    const unknownEngine = await target.stroke({
      kind: 'stroke',
      engine: { id: 'unknown-engine', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [{ x: Math.round(canvas.width / 2), y: Math.round(canvas.height / 2), pressure: 0.7, time: 0 }]
    });
    expect(unknownEngine).toMatchObject({ applied: false });
    await paint.assertNoUnexpectedErrors();
  });
}

for (const seed of craftSeeds) {
  test(`flats, adjustments, folders and picks keep every invariant and the picture (seed=${seed})`, async ({ paint }, testInfo) => {
    testInfo.setTimeout(240_000);
    await paint.goto('worker');
    await paint.page.evaluate((seed) => window.__paintDebug!.startIntents({ seed }), seed);
    const setup = await setupBrowserEngines(paint);
    const browser = await createBrowserGremlinTarget(paint, setup.presets, { crafts: true });
    /** What came of each action, by operator and status: a session that only bounces off refusals proves nothing. */
    const outcomes: Record<string, number> = {};
    const target: GremlinTarget = {
      ...browser,
      async dispatch(id, params, meta) {
        // Applying a mask bakes it in: nothing changes on the screen.
        const before = id === 'layer.applyMask' ? await readPicture(paint.page) : undefined;
        const answer = await browser.dispatch(id, params, meta);
        // An area without paint is refused with a notice, which only the pixels can tell beforehand.
        const outcome: GremlinDispatchOutcome =
          answer.status === 'rolled-back' && answer.reason?.includes('contains no pixels')
            ? { status: 'refused', code: 'disabled', reason: answer.reason, requestId: answer.requestId }
            : answer;
        if (before && outcome.status === 'committed') {
          const after = await readPicture(paint.page);
          const worst = after.reduce((most, value, index) => Math.max(most, Math.abs(value - before[index]!)), 0);
          expect(worst, `${id} changed the picture`).toBeLessThanOrEqual(2);
        }

        const key = `${id} ${outcome.status}`;
        outcomes[key] = (outcomes[key] ?? 0) + 1;
        return outcome;
      },
      captureIntents: () => paint.page.evaluate(() => window.__paintDebug!.exportIntents())
    };
    const canvas = await paint.page.evaluate(() => window.__paintDebug!.getState().canvas);
    const result = await runGremlinSession(target, {
      seed,
      steps: gremlinSteps,
      engines: setup.engines,
      canvas,
      initialActions: generateGremlinSequence({ seed, length: 2, canvas, operators: [], engines: setup.engines }),
      strokeProbability: 0.25,
      includeFaults: true,
      faultProbability: 0.03,
      requireNonZeroUndo: true,
      customCheck: () => pictureMismatch(paint.page)
    });

    await mkdir(testInfo.outputDir, { recursive: true });
    await writeFile(testInfo.outputPath('actions.json'), JSON.stringify(result.actions, null, 1));
    console.info(`[gremlin crafts seed=${seed} steps=${gremlinSteps}] undo=${result.undoSteps} ${JSON.stringify(outcomes)} ${JSON.stringify(result.violations)}`);
    expect(result.violations).toEqual([]);
    expect(Object.keys(outcomes).filter((key) => key.startsWith('craft.') && key.endsWith('committed'))).not.toEqual([]);
    expect(result.redoSteps).toBe(result.undoSteps);
    const replay = await paint.page.evaluate((json) => window.__paintDebug!.replayIntents(JSON.parse(json)), JSON.stringify(result.tape));
    expect(replay.documentHash).toBe(result.documentHash);
    await paint.assertNoUnexpectedErrors();
  });
}

test('gremlin shrinker minimizes a synthetic post-fault persistence defect with full invariants and replays in a fresh context', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  await paint.goto('worker');
  const setup = await setupBrowserEngines(paint);
  const baseline = await captureEditorBaseline(paint, setup.presets);
  const startDocument = await page.evaluate(() => window.__paintDebug!.exportPaintFile());
  const baselineHash = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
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

  // The shipped product recovers cleanly from every injectable storage fault, so we attach an explicitly labelled
  // synthetic harness-boundary invariant breach (post-fault committed-edit loss across saveAndReload). Healthy
  // recovery (fault-only or edit-only candidates) passes with zero violations; shrinking requires >= 1 history step.
  const resetTarget = async () => {
    await resetEditorState(paint, startDocument, setup.presets, baseline);
    const baseTarget = await createBrowserGremlinTarget(paint, setup.presets, { expectFaults: true });
    return withSyntheticPostFaultDataLossDefect(baseTarget, paint, startDocument, baselineHash);
  };

  const fullInvariantOptions = {
    checkUndoRedo: true,
    requireNonZeroUndo: true,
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
    note: 'Synthetic harness-boundary invariant breach (post-fault committed-edit loss across IndexedDB reload) shrunk with all invariants enabled on WebGPU.'
  });

  console.info(
    `[gremlin shrink] ${failingSequence.length}->${shrunk.bundle.actions.sequence.length} evals=${shrunk.shrink.evaluations} sequence=${JSON.stringify(shrunk.bundle.actions.sequence.map((a) => (a.kind === 'dispatch' ? a.id : a.kind === 'stroke' ? `stroke:${a.engine.id}` : `fault:${a.fault}`)))} fingerprints=${JSON.stringify(shrunk.bundle.actions.violations.map(violationFingerprint))}`
  );

  expect(shrunk.shrink.reproduced).toBe(true);
  expect(shrunk.shrink.reduced).toBe(true);
  expect(shrunk.bundle.actions.sequence).toHaveLength(2);
  expect(shrunk.bundle.actions.sequence.some((action) => action.kind === 'fault' && action.fault === 'storage-error')).toBe(true);
  expect(shrunk.bundle.actions.sequence.some((action) => action.kind !== 'fault')).toBe(true);
  expect(shrunk.bundle.actions.violations.some((violation) => violation.kind === 'trace-error')).toBe(false);
  expect(shrunk.bundle.actions.violations.map(violationFingerprint)).toContain(
    'save-reload-mismatch:Storage save/reload round-trip diverged (before=<hash>, after=<hash>).'
  );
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

  // Verify the final minimal bundle replays and reproduces the exact failure in a completely fresh browser context.
  const freshPage = await paint.newIsolatedPage();
  await freshPage.goto('worker');
  const freshSetup = await setupBrowserEngines(freshPage);
  const freshBaseTarget = await createBrowserGremlinTarget(freshPage, freshSetup.presets, { expectFaults: true });
  const freshTarget = withSyntheticPostFaultDataLossDefect(freshBaseTarget, freshPage, startDocument, baselineHash);
  const replayed = await replayGremlinBundle(freshTarget, parsed, fullInvariantOptions);

  expect(replayed.ok).toBe(false);
  expect(replayed.undoSteps).toBeGreaterThanOrEqual(1);
  expect(replayed.violations.some((violation) => violation.kind === 'trace-error')).toBe(false);
  expect(replayed.violations.map(violationFingerprint)).toContain(
    'save-reload-mismatch:Storage save/reload round-trip diverged (before=<hash>, after=<hash>).'
  );

  await freshPage.assertNoUnexpectedErrors();
  await paint.assertNoUnexpectedErrors();
});

test('mixed-action bundle replays state-changing dispatches, multi-engine strokes, and undo identically in a fresh context', async ({
  paint
}) => {
  await paint.goto('worker');
  const setup = await setupBrowserEngines(paint);
  const startDocument = await paint.page.evaluate(() => window.__paintDebug!.exportPaintFile());
  const { environment, canvasOffset, canvasTarget } = await captureCanvasContext(paint);
  const canvas = await paint.page.evaluate(() => window.__paintDebug!.getState().canvas);
  const center = { x: Math.round(canvas.width / 2), y: Math.round(canvas.height / 2) };

  const mixedSequence: GremlinAction[] = [
    { kind: 'dispatch', id: 'layer.add' },
    { kind: 'dispatch', id: 'color.set', params: { color: '#d9480f' } },
    { kind: 'dispatch', id: 'brush.setSize', params: { size: 22 } },
    { kind: 'dispatch', id: 'layer.setBlend', params: { blend: 'multiply' } },
    { kind: 'dispatch', id: 'layer.setOpacity', params: { opacity: 0.75 } },
    {
      kind: 'stroke',
      engine: { id: 'ribbon', settings: { ...customRibbonSettings } },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 50, y: center.y - 25, pressure: 0.55, tiltX: 12, tiltY: -6, time: 0 },
        { x: center.x + 10, y: center.y - 5, pressure: 0.85, tiltX: 14, tiltY: -4, time: 20 },
        { x: center.x + 60, y: center.y + 15, pressure: 0.65, tiltX: 10, tiltY: -2, time: 40 }
      ]
    },
    { kind: 'dispatch', id: 'color.set', params: { color: '#1971c2' } },
    {
      kind: 'stroke',
      engine: { id: 'abr', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 35, y: center.y + 30, pressure: 0.7, tiltX: 0, tiltY: 0, time: 0 },
        { x: center.x + 45, y: center.y - 20, pressure: 0.9, tiltX: 6, tiltY: 4, time: 22 }
      ]
    },
    { kind: 'dispatch', id: 'layer.add' },
    {
      kind: 'stroke',
      engine: { id: 'round', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 20, y: center.y - 40, pressure: 0.8, tiltX: 0, tiltY: 0, time: 0 },
        { x: center.x + 25, y: center.y + 35, pressure: 0.85, tiltX: 0, tiltY: 0, time: 18 }
      ]
    },
    { kind: 'dispatch', id: 'history.undo' },
    {
      kind: 'stroke',
      engine: { id: 'round', settings: {} },
      tool: 'brush',
      pointerType: 'pen',
      points: [
        { x: center.x - 10, y: center.y + 10, pressure: 0.75, tiltX: 0, tiltY: 0, time: 0 },
        { x: center.x + 30, y: center.y + 40, pressure: 0.8, tiltX: 0, tiltY: 0, time: 20 }
      ]
    }
  ];

  const target = await createBrowserGremlinTarget(paint, setup.presets);
  const original = await runGremlinSequence(target, mixedSequence, {
    checkUndoRedo: false,
    checkSaveReload: false,
    checkExportImport: false
  });
  expect(original.violations).toEqual([]);
  expect(original.ok).toBe(true);
  expect(original.strokeStats.bySolver).toEqual({ ribbon: 1, abr: 1, round: 2 });
  const expectedLayers = await captureOrderedLayerSnapshot(paint);

  const bundle = buildFailureBundle({
    seed: 6666,
    originalLength: mixedSequence.length,
    sequence: mixedSequence,
    violations: [],
    diagnostics: await target.diagnostics?.(),
    startDocument,
    canvasOffset,
    canvasTarget,
    environment,
    note: 'Mixed-action bundle verified through complete actions-channel replay in a fresh context.'
  });

  const parsed = parseFailureBundle(JSON.stringify(bundle));
  const replayPage = await paint.newIsolatedPage();
  await replayPage.goto('worker');
  const replaySetup = await setupBrowserEngines(replayPage);
  const replayTarget = await createBrowserGremlinTarget(replayPage, replaySetup.presets);

  // Dirty the fresh page before replaying so replayGremlinBundle proves it restores startDocument first.
  await replayTarget.dispatch('layer.add');
  const replayed = await replayGremlinBundle(replayTarget, parsed, {
    checkUndoRedo: false,
    checkSaveReload: false,
    checkExportImport: false
  });

  expect(replayed.violations).toEqual([]);
  expect(replayed.ok).toBe(true);
  expect(replayed.documentHash).toBe(original.documentHash);
  expect(replayed.strokeStats.bySolver).toEqual(original.strokeStats.bySolver);
  expect(await captureOrderedLayerSnapshot(replayPage)).toEqual(expectedLayers);
  await replayPage.assertNoUnexpectedErrors();
  await paint.assertNoUnexpectedErrors();
});

test('emitted failure bundle Phase 0 recording replays pointer strokes faithfully through readRecording and replayRecording', async ({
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
    note: 'Gremlin pointer-stroke bundle verified via Phase 0 readRecording + replayRecording.'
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
  readonly abrTipSha256: string;
  readonly ribbon: string;
};

type EditorBaseline = {
  readonly brushId: string;
  readonly color: string;
  readonly sizesByPreset: Readonly<Record<string, number>>;
};

/**
 * Imports genuine `.paintbrush` archives via `brush.importFile` for a sampled ABR brush and a custom-nib ribbon brush
 * (`nibAngle: 30, nibAspect: 0.25`), verifies all three engines are selectable in the live LEGO app, and returns the
 * engine catalog and preset map (including the sampled ABR tip asset SHA-256).
 */
async function setupBrowserEngines(paint: PaintPage): Promise<{
  readonly engines: GremlinBrushEngineSpec[];
  readonly presets: BrowserPresetMap;
}> {
  const abrArchive = await buildSampledAbrArchive();
  const abrArchiveBytes = Array.from(abrArchive.bytes);
  const ribbonArchiveBytes = Array.from(
    buildRibbonArchive(customRibbonPresetId, customRibbonSettings.nibAngle, customRibbonSettings.nibAspect)
  );
  const presets = await paint.page.evaluate(
    async ({ abrBytes, abrId, abrTipSha256, ribbonBytes, ribbonId }) => {
      const debug = window.__paintDebug!;
      const chooseAndCheck = async (id: string) => {
        const outcome = await debug.dispatch('brush.choosePreset', { id });
        await debug.waitSettled({ persisted: false });
        return outcome.status === 'committed' && debug.getState().brush.id === id;
      };
      const ensureImported = async (id: string, bytes: number[]) => {
        if (await chooseAndCheck(id)) {
          return;
        }

        const file = new File([new Uint8Array(bytes)], `${id}.paintbrush`, { type: 'application/zip' });
        const imported = await debug.dispatch('brush.importFile', { file });
        if (imported.status !== 'committed') {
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
      return { round: 'builtin:soft-round', abr: abrId, abrTipSha256, ribbon: ribbonId } as const;
    },
    {
      abrBytes: abrArchiveBytes,
      abrId: sampledAbrPresetId,
      abrTipSha256: abrArchive.tipSha256,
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

/** Builds a minimal valid `.paintbrush` archive with a real 8×8 sampled R8 tip image and returns its asset SHA-256. */
async function buildSampledAbrArchive(): Promise<{ readonly bytes: Uint8Array; readonly tipSha256: string }> {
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
  return {
    bytes: writeArchive(manifest, new Map([[file, doc]]), new Map([[`assets/${sha256}.png`, png]])),
    tipSha256: sha256
  };
}

/** Captures the initial preset, color, and per-preset sizes so resets restore exact fresh-page brush state. */
async function captureEditorBaseline(paint: PaintPage, presets: BrowserPresetMap): Promise<EditorBaseline> {
  return paint.page.evaluate(async (presetIds) => {
    const debug = window.__paintDebug!;
    const current = debug.getState().brush;
    const sizesByPreset: Record<string, number> = {};

    for (const id of [presetIds.abr, presetIds.ribbon, presetIds.round]) {
      await debug.dispatch('brush.choosePreset', { id });
      await debug.waitSettled({ persisted: false });
      sizesByPreset[id] = debug.getState().brush.size;
    }

    await debug.dispatch('brush.choosePreset', { id: current.id });
    await debug.waitSettled({ persisted: false });
    debug.clearTrace();

    return {
      brushId: current.id,
      color: current.color,
      sizesByPreset
    };
  }, presets);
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

/** Captures UUID-independent ordered layer metadata and tile hashes for cross-context replay parity checks. */
async function captureOrderedLayerSnapshot(paint: PaintPage) {
  return paint.page.evaluate(async () => {
    const debug = window.__paintDebug!;
    const state = debug.getState();
    const tileHashes = await debug.getLayerTileHashes();
    return {
      activeIndex: state.layers.findIndex((layer) => layer.id === state.activeId),
      activeTarget: state.activeTarget,
      linearBlending: state.linearBlending,
      layers: state.layers.map((layer) => ({
        kind: layer.kind,
        visible: layer.visible,
        opacity: layer.opacity,
        blend: layer.blend,
        hasMask: layer.hasMask,
        tiles: tileHashes[layer.id] ?? {},
        maskTiles: layer.maskId ? (tileHashes[layer.maskId] ?? {}) : {}
      }))
    };
  });
}

/**
 * Restores a complete editor baseline per shrink candidate: document, selection, symmetry, camera, shared colors,
 * shared brush size, per-preset opacity overrides, and eraser mode so no candidate can inherit mutations from an
 * earlier evaluation.
 */
async function resetEditorState(
  paint: PaintPage,
  startDocument: string,
  presets: BrowserPresetMap,
  baseline: EditorBaseline
): Promise<void> {
  await paint.page.evaluate(
    async ({ base64, presetIds, initial }) => {
      const debug = window.__paintDebug!;
      await debug.dispatch('session.cancel');
      await debug.dispatch('selection.deselect');
      await debug.loadPaintFile(base64);
      await debug.dispatch('symmetry.setMode', { mode: 'off' });
      await debug.dispatch('camera.reset');
      await debug.dispatch('color.reset');
      await debug.dispatch('color.set', { color: initial.color });

      // Reset per-preset size and remembered opacity across every preset and both brush/eraser slots.
      for (const id of [presetIds.abr, presetIds.ribbon, presetIds.round]) {
        const size = initial.sizesByPreset[id] ?? initial.sizesByPreset[presetIds.round] ?? 16;
        await debug.dispatch('brush.choosePreset', { id });
        await debug.dispatch('brush.setSize', { size });
        await debug.dispatch('brush.setOpacity', { opacity: 1 });
      }

      const defaultSize = initial.sizesByPreset[initial.brushId] ?? initial.sizesByPreset[presetIds.round] ?? 16;
      await debug.dispatch('tool.choose', { tool: 'eraser' });
      await debug.dispatch('brush.setSize', { size: defaultSize });
      await debug.dispatch('tool.choose', { tool: 'brush' });
      await debug.dispatch('color.setClear', { on: false });
      await debug.dispatch('brush.choosePreset', { id: initial.brushId });
      await debug.dispatch('brush.setSize', { size: defaultSize });
      await debug.dispatch('brush.setOpacity', { opacity: 1 });
      await debug.waitSettled({ persisted: true });
      debug.clearTrace();
    },
    { base64: startDocument, presetIds: presets, initial: baseline }
  );
}

/**
 * Explicitly labelled synthetic harness-boundary defect wrapper for shrinker verification.
 *
 * Because the shipped Paint storage recovers cleanly from every injectable `storage-error` fault, this wrapper
 * simulates a post-fault persistence data-loss bug at the harness boundary: after a real `storage-error` fault
 * occurs and recovers, if the document contains committed edits (`documentHash !== baselineHash`), `saveAndReload()`
 * performs the real IndexedDB `page.reload()` and then reverts the document to `startDocument`, triggering a genuine
 * `save-reload-mismatch` invariant failure. Fault-only candidates (no committed edits) and edit-only candidates (no
 * storage fault) both pass cleanly.
 */
function withSyntheticPostFaultDataLossDefect(
  base: GremlinTarget,
  paint: PaintPage,
  startDocument: string,
  baselineHash: string
): GremlinTarget {
  let sawStorageFault = false;

  return {
    ...base,
    async fault(kind) {
      await base.fault?.(kind);
      if (kind === 'storage-error') {
        sawStorageFault = true;
      }
    },
    async loadStartDocument(base64) {
      sawStorageFault = false;
      await base.loadStartDocument?.(base64);
    },
    async saveAndReload() {
      const beforeHash = await base.documentHash();
      await base.saveAndReload();
      if (sawStorageFault && beforeHash !== baselineHash) {
        await paint.page.evaluate(async (base64) => {
          await window.__paintDebug!.loadPaintFile(base64);
          await window.__paintDebug!.waitSettled({ persisted: true });
        }, startDocument);
      }
    }
  };
}

type BrowserTargetOptions = {
  /**
   * When `true` (default), each checkpoint that actually consumes an injected `storage-error` reserves its exact
   * 2 expected trace rows scoped to that checkpoint's sequence window.
   */
  readonly expectFaults?: boolean;
  /** Offers {@link craftGremlinOperators} beside the editor's own operators. */
  readonly crafts?: boolean;
};

type ExpectedTraceRow = {
  readonly message: string;
  readonly background: boolean;
  readonly minSeq: number;
  readonly maxSeq: number;
};

/** Wraps a live LEGO editor page behind the environment-agnostic {@link GremlinTarget} interface. */
async function createBrowserGremlinTarget(
  paint: PaintPage,
  presets: BrowserPresetMap,
  options: BrowserTargetOptions = {}
): Promise<GremlinTarget> {
  const { page } = paint;
  const expectFaults = options.expectFaults ?? true;
  const initialBaseline = await captureEditorBaseline(paint, presets);
  let storageFaultArmed = false;
  let lastMutationDirty = false;
  let expectedTraceRows: ExpectedTraceRow[] = [];
  const archivedCommands: unknown[] = [];
  const archivedEvents: unknown[] = [];
  const archivedGpuErrors: PaintTraceError[] = [];
  const archivedUnexpectedTraceErrors: PaintTraceError[] = [];
  const archivedRawErrors: PaintTraceError[] = [];

  // Subscribe telemetry at session start so gpuBytes samples flow with monotonic debugSequence numbers.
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
        (allowed) =>
          entry.sequence >= allowed.minSeq &&
          entry.sequence <= allowed.maxSeq &&
          entry.message === allowed.message &&
          Boolean(entry.background) === allowed.background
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
      const beforeErrorSeq = await page.evaluate(() => window.__paintDebug!.getTrace().errors.at(-1)?.sequence ?? 0);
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

      const afterErrorSeq = await page.evaluate(() => window.__paintDebug!.getTrace().errors.at(-1)?.sequence ?? 0);
      if (expectFaults) {
        // Reserve the exact 2 trace rows (1 background runtime error + 1 rejected settle probe) for this consumed
        // checkpoint only, bounded to its sequence window so consecutive fault injections never leak spare rows.
        expectedTraceRows.push(
          {
            message: injectedStorageErrorMessage,
            background: true,
            minSeq: beforeErrorSeq + 1,
            maxSeq: afterErrorSeq
          },
          {
            message: injectedStorageErrorMessage,
            background: false,
            minSeq: beforeErrorSeq + 1,
            maxSeq: afterErrorSeq
          }
        );
        paint.expectErrors([{ message: injectedStorageErrorMessage }]);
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
      // The editor's input guard rejects folder targets, including folder masks.
      activePaintable: snapshot.current.activePaintable &&
        snapshot.current.layers.find(({ id }) => id === snapshot.current.activeId)?.kind !== 'group',
      tool: snapshot.current.tool,
      transformActive: snapshot.transformActive,
      hasClipboard: snapshot.current.hasClipboard,
      canUndo: snapshot.current.canUndo,
      canRedo: snapshot.current.canRedo
    };
  };

  const listOperators = async () => [
    ...(await page.evaluate(() => window.__paintDebug!.listOperators())),
    ...(options.crafts ? craftGremlinOperators : [])
  ];

  const dispatch = async (
    id: string,
    params?: unknown,
    meta?: { readonly layerIndex?: number }
  ): Promise<GremlinDispatchOutcome> => {
    if (id.startsWith('craft.')) {
      const outcome = await dispatchCraftGremlin(page, id, params);
      lastMutationDirty ||= outcome.status === 'committed';
      await settle(storageFaultArmed && lastMutationDirty);
      return outcome;
    }

    const preflight = await page.evaluate(
      async ({ operatorId, rawParams, layerIndex }) => {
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
            operatorId === 'selection.copyToLayer' ||
            operatorId === 'selection.moveToLayer' ||
            operatorId === 'selection.delete') &&
          !state.activePaintable
        ) {
          return { skip: true as const };
        }

        if (operatorId === 'selection.paste' && (!state.activePaintable || !state.hasClipboard)) {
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
      { operatorId: id, rawParams: params, layerIndex: meta?.layerIndex }
    );

    if (preflight.skip) {
      return { status: 'refused', code: 'disabled', reason: 'The replay target is unavailable.', requestId: crypto.randomUUID() };
    }

    const outcome = await page.evaluate(
      ({ operatorId, resolvedParams }) => window.__paintDebug!.dispatch(operatorId, resolvedParams),
      { operatorId: id, resolvedParams: preflight.params }
    );

    if (outcome.status === 'committed' && mutatesDocument(id)) {
      lastMutationDirty = true;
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
      async ({ engineId, requestedSettings, preset, abrTipSha256, tool, points, pointerType }) => {
        const debug = window.__paintDebug!;
        const state = debug.getState();
        const transformActive = debug.listOperators().some((op) => op.id === 'transform.confirm' && op.enabled);
        if (!state.activePaintable || transformActive || state.layers.find(({ id }) => id === state.activeId)?.kind === 'group') {
          return { applied: false as const, skippedReason: 'Active target is not paintable.' };
        }

        if (state.activeTarget === 'mask' && engineId !== 'round') {
          return { applied: false as const, skippedReason: 'Mask painting requires the round engine.' };
        }

        const chosen = await debug.dispatch('brush.choosePreset', { id: preset });
        if (chosen.status !== 'committed') {
          return { applied: false as const, skippedReason: `brush.choosePreset(${preset}) returned ${chosen.status}.` };
        }

        if (tool === 'eraser') {
          const modeOutcome = await debug.dispatch('color.setClear', { on: true });
          if (modeOutcome.status !== 'committed') {
            return {
              applied: false as const,
              skippedReason: `Engine "${engineId}" cannot paint with the clear color (${modeOutcome.status}).`
            };
          }
        } else {
          await debug.dispatch('tool.choose', { tool: 'brush' });
          await debug.dispatch('color.setClear', { on: false });
        }

        await debug.waitSettled({ persisted: false });
        const selectedPreset = debug.getState().brush.id;
        if (selectedPreset !== preset) {
          return {
            applied: false as const,
            skippedReason: `Requested preset "${preset}", but active preset remained "${selectedPreset}".`
          };
        }

        const beforeTrace = debug.getTrace();
        const beforeSeq = beforeTrace.commands.at(-1)?.sequence ?? 0;
        const beforeReceiptOpId = beforeTrace.receipts.at(-1)?.opId ?? 0;

        await debug.synthStroke({
          points: points.map((point) => ({ ...point })),
          pointerType,
          coordinates: 'canvas'
        });
        await debug.waitSettled({ persisted: false });

        const afterTrace = debug.getTrace();
        const strokeReceipts = afterTrace.receipts.filter(
          (receipt) => receipt.opId > beforeReceiptOpId && receipt.kind === 'stroke'
        );
        const rejectedReceipt = strokeReceipts.find((receipt) => receipt.status !== 'committed');
        if (rejectedReceipt) {
          return {
            applied: false as const,
            skippedReason: `Stroke receipt was ${rejectedReceipt.status}${rejectedReceipt.reason ? ` (${rejectedReceipt.reason})` : ''}.`
          };
        }

        const committedReceipt = strokeReceipts.at(-1);
        if (!committedReceipt) {
          return { applied: false as const, skippedReason: 'No committed stroke receipt was emitted at settlement.' };
        }

        const resolved = committedReceipt.stroke;
        if (!resolved || !resolved.engineId || !resolved.solverId) {
          return {
            applied: false as const,
            skippedReason: 'Committed stroke receipt did not report authoritative engineId/solverId.'
          };
        }

        // Normalize only the known eraser->round routing; unknown engines/solvers are never mapped to round.
        const actualEngine =
          resolved.engineId === 'eraser' && tool === 'eraser' && resolved.solverId === 'round'
            ? 'round'
            : resolved.engineId;
        const solverId = resolved.solverId;
        const resourceId = resolved.resourceId;
        const sampledAbr =
          solverId === 'abr' &&
          typeof resourceId === 'string' &&
          resourceId.length > 0 &&
          resourceId !== 'paint-analytic-round' &&
          resourceId.endsWith(abrTipSha256);

        if (engineId === 'abr' && !sampledAbr) {
          return {
            applied: false as const,
            skippedReason: `ABR stroke did not resolve sampled tip resource "${abrTipSha256}" (solver="${solverId}", resourceId="${String(resourceId)}").`
          };
        }

        const beginCommand = [...afterTrace.commands]
          .reverse()
          .find((entry) => entry.sequence > beforeSeq && entry.type === 'begin');
        const beginBrush = beginCommand?.details.brush as
          | {
              tool?: string;
              engine?: { id?: string; settings?: Record<string, unknown> } | null;
            }
          | undefined;
        const engineSettings = beginBrush?.engine?.settings ?? {};

        if (tool === 'eraser') {
          const erased =
            solverId === 'abr' ? engineSettings.blendMode === 'Cler' : beginBrush?.tool === 'eraser';
          if (!erased) {
            return {
              applied: false as const,
              skippedReason: `Eraser stroke on solver "${solverId}" did not configure erasing.`
            };
          }
        }

        // Check whether requested ribbon nib settings match the active preset.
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
          solverId,
          ...(resourceId !== undefined ? { resourceId } : {}),
          presetId: selectedPreset,
          sampledAbr,
          settingsApplied
        };
      },
      {
        engineId: action.engine.id,
        requestedSettings: action.engine.settings,
        preset: presetId,
        abrTipSha256: presets.abrTipSha256,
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
    await page.evaluate((faultKind) => window.__paintDebug!.injectFault(faultKind), kind);
    storageFaultArmed = true;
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
    await resetEditorState(paint, base64, presets, initialBaseline);
    storageFaultArmed = false;
    lastMutationDirty = false;
    expectedTraceRows = [];
    archivedCommands.length = 0;
    archivedEvents.length = 0;
    archivedGpuErrors.length = 0;
    archivedUnexpectedTraceErrors.length = 0;
    archivedRawErrors.length = 0;
    await subscribeTelemetry();
  };

  let paintTarget: { id: string; target: 'mask' | 'pixels' } | undefined;
  const undoAll = async () => {
    await closeActiveTransform();
    paintTarget = await page.evaluate(() => {
      const { activeId, activeTarget } = window.__paintDebug!.getState();
      return { id: activeId, target: activeTarget === 'mask' ? ('mask' as const) : ('pixels' as const) };
    });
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

    // Choosing a layer is no undo step, yet the hash covers it: a choice made after the last edit has to be made again.
    if (paintTarget) {
      await page.evaluate((params) => window.__paintDebug!.dispatch('layer.select', params), paintTarget);
      paintTarget = undefined;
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
    const { minSequence, targetRevision } = await page.evaluate(() => {
      const debug = window.__paintDebug!;
      return {
        minSequence: debug.getTelemetry()?.debugSequence ?? 0,
        targetRevision: debug.getState().revision
      };
    });

    // Trigger a post-action settle so the runtime publishes a fresh telemetry sample reflecting the final state.
    await settle(false);

    await page
      .waitForFunction(
        ({ minSeq, minRev }) => {
          const telemetry = window.__paintDebug?.getTelemetry();
          return (
            telemetry !== undefined &&
            typeof telemetry.gpuBytes === 'number' &&
            telemetry.gpuBytes > 0 &&
            (telemetry.debugSequence ?? 0) > minSeq &&
            (telemetry.debugRevision ?? -1) >= minRev
          );
        },
        { minSeq: minSequence, minRev: targetRevision },
        { timeout: 5_000 }
      )
      .catch(() => undefined);

    const snapshot = await page.evaluate(
      async ({ minSeq, minRev }) => {
        const debug = window.__paintDebug!;
        const tileHashes = await debug.getLayerTileHashes();
        const telemetry = debug.getTelemetry();
        const fresh =
          telemetry !== undefined &&
          typeof telemetry.gpuBytes === 'number' &&
          telemetry.gpuBytes > 0 &&
          (telemetry.debugSequence ?? 0) > minSeq &&
          (telemetry.debugRevision ?? -1) >= minRev;
        return { tileHashes, gpuBytes: fresh ? telemetry.gpuBytes : undefined };
      },
      { minSeq: minSequence, minRev: targetRevision }
    );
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
    id === 'selection.copyToLayer' ||
    id === 'selection.moveToLayer' ||
    id === 'selection.delete' ||
    id === 'transform.confirm'
  );
}

const sampledAbrPresetId = 'gremlin-sampled-abr';
const customRibbonPresetId = 'gremlin-ribbon-30-025';
const customRibbonSettings = { nibAngle: 30, nibAspect: 0.25 } as const;
const injectedStorageErrorMessage = 'Injected Paint storage write failure.';
const maxHistoryWalk = 512;
