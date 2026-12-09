import { writeFile } from 'node:fs/promises';
import {
  parseFailureBundle,
  replayGremlinBundle,
  runGremlinSession,
  shrinkGremlinFailure,
  type GremlinAction,
  type GremlinBrushEngineSpec,
  type GremlinDispatchOutcome,
  type GremlinStrokeAction,
  type GremlinTarget,
  type GremlinTargetState
} from '@app-game/paint-core/fuzz/index';
import { TILE_BYTES } from '@app-game/paint-core/tilePixels';
import { expect, test, type PaintPage } from './support/fixtures';

const gremlinSeeds = [1001, 2002] as const;

for (const seed of gremlinSeeds) {
  test(`gremlin fuzzer preserves all invariants on GPU (seed=${seed})`, async ({ paint }) => {
    await paint.goto('worker');
    const detected = await detectBrowserEngines(paint);
    const target = createBrowserGremlinTarget(paint, detected.ribbonPresetId);
    const canvas = await paint.page.evaluate(() => window.__paintDebug!.getState().canvas);

    const result = await runGremlinSession(target, {
      seed,
      steps: 20,
      engines: detected.engines,
      canvas,
      includeFaults: true,
      faultProbability: 0.06,
      budget: {
        maxTiles: 256,
        maxTileBytes: 256 * TILE_BYTES,
        maxGpuBytes: 256 * 1024 * 1024
      }
    });

    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.actions).toHaveLength(20);
    expect(result.redoSteps).toBe(result.undoSteps);
    expect(result.documentHash).toMatch(/^[0-9a-f]{16}$/);
    await paint.assertNoUnexpectedErrors();
  });
}

test('gremlin shrinker minimizes an injected GPU failure and emits a replayable failure bundle', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  await paint.goto('worker');
  const detected = await detectBrowserEngines(paint);
  const emptyDocumentBase64 = await page.evaluate(() => window.__paintDebug!.exportPaintFile());
  const environment = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    devicePixelRatio: window.devicePixelRatio,
    maxTouchPoints: navigator.maxTouchPoints,
    rawPointerUpdates: 'onpointerrawupdate' in window
  }));

  const canvas = await page.evaluate(() => window.__paintDebug!.getState().canvas);
  const strokeCenter = { x: Math.round(canvas.width / 2), y: Math.round(canvas.height / 2) };
  const injectedAdd: GremlinAction = { kind: 'dispatch', id: 'layer.add' };
  const injectedStroke: GremlinAction = {
    kind: 'stroke',
    engine: { id: 'round', settings: {} },
    tool: 'brush',
    pointerType: 'pen',
    points: [
      { x: strokeCenter.x - 40, y: strokeCenter.y, pressure: 0.7, tiltX: 10, tiltY: -5, time: 0 },
      { x: strokeCenter.x + 40, y: strokeCenter.y + 12, pressure: 0.9, tiltX: 14, tiltY: -2, time: 24 }
    ]
  };

  // Embed the two triggering actions inside a 10-action sequence of benign editor operations.
  const failingSequence: GremlinAction[] = [
    { kind: 'dispatch', id: 'brush.setSize', params: { size: 24 } },
    { kind: 'dispatch', id: 'color.set', params: { color: '#1971c2' } },
    injectedAdd,
    { kind: 'dispatch', id: 'layer.setBlend', params: { blend: 'multiply' } },
    { kind: 'dispatch', id: 'brush.setOpacity', params: { opacity: 0.8 } },
    { kind: 'dispatch', id: 'camera.toggleMirror' },
    injectedStroke,
    { kind: 'dispatch', id: 'camera.reset' },
    { kind: 'dispatch', id: 'color.swap' },
    { kind: 'dispatch', id: 'layer.setBlend', params: { blend: 'normal' } }
  ];

  // Predicate fails only when `layer.add` precedes a `stroke` and actually alters the document on GPU.
  const injectedCheck = async (target: GremlinTarget, actions: readonly GremlinAction[]) => {
    let sawAdd = false;
    let sawStrokeAfterAdd = false;
    for (const action of actions) {
      if (action.kind === 'dispatch' && action.id === 'layer.add') {
        sawAdd = true;
      } else if (sawAdd && action.kind === 'stroke') {
        sawStrokeAfterAdd = true;
      }
    }

    if (!sawStrokeAfterAdd) {
      return undefined;
    }

    const memory = await target.memory();
    return memory.tileCount > 0 ? 'Injected predicate: layer.add followed by committed stroke.' : undefined;
  };

  const resetTarget = async () => {
    await page.evaluate(async (base64) => {
      const debug = window.__paintDebug!;
      await debug.dispatch('session.cancel');
      await debug.loadPaintFile(base64);
      await debug.dispatch('tool.choose', { tool: 'brush' });
      await debug.dispatch('brush.choosePreset', { id: 'builtin:soft-round' });
      await debug.dispatch('camera.reset');
      await debug.waitSettled({ persisted: false });
      debug.clearTrace();
    }, emptyDocumentBase64);
    return createBrowserGremlinTarget(paint, detected.ribbonPresetId);
  };

  const shrunk = await shrinkGremlinFailure({
    seed: 9090,
    actions: failingSequence,
    createTarget: resetTarget,
    runOptions: {
      checkUndoRedo: false,
      checkSaveReload: false,
      customCheck: injectedCheck
    },
    shrinkOptions: { maxEvaluations: 40 },
    environment,
    note: 'Injected gremlin failure shrunk on real WebGPU editor.'
  });

  expect(shrunk.shrink.reproduced).toBe(true);
  expect(shrunk.shrink.reduced).toBe(true);
  expect(shrunk.bundle.actions.sequence).toHaveLength(2);
  expect(shrunk.bundle.actions.sequence[0]).toEqual(injectedAdd);
  expect(shrunk.bundle.actions.sequence[1]).toEqual(injectedStroke);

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

  // Replay the serialized bundle against a reset GPU session and confirm it reproduces the failure cleanly.
  const replayTarget = await resetTarget();
  const replayed = await replayGremlinBundle(replayTarget, parsed, {
    checkUndoRedo: false,
    checkSaveReload: false,
    customCheck: injectedCheck
  });
  expect(replayed.ok).toBe(false);
  expect(replayed.violations.some((violation) => violation.kind === 'custom')).toBe(true);
  await paint.assertNoUnexpectedErrors();
});

/**
 * Probes which brush engines can be selected in the running LEGO app at runtime so ribbon strokes are included
 * automatically once Track 4A registers a ribbon preset/engine without breaking before it lands.
 */
async function detectBrowserEngines(paint: PaintPage): Promise<{
  readonly engines: GremlinBrushEngineSpec[];
  readonly ribbonPresetId?: string;
}> {
  const engines: GremlinBrushEngineSpec[] = [
    { id: 'round', settings: {}, weight: 3, maskCompatible: true },
    { id: 'abr', settings: {}, weight: 2, maskCompatible: false }
  ];

  const ribbonPresetId = await paint.page.evaluate(async () => {
    const debug = window.__paintDebug!;
    const initialPreset = debug.getState().brush.id;

    for (const candidate of ['builtin:ribbon', 'ribbon']) {
      await debug.dispatch('brush.choosePreset', { id: candidate });
      await debug.waitSettled({ persisted: false });
      if (debug.getState().brush.id === candidate) {
        if (initialPreset) {
          await debug.dispatch('brush.choosePreset', { id: initialPreset });
          await debug.waitSettled({ persisted: false });
        }

        return candidate;
      }
    }

    return undefined;
  });

  if (ribbonPresetId) {
    engines.push({ id: 'ribbon', settings: { nibAngle: 30, nibAspect: 0.25 }, weight: 2, maskCompatible: false });
  }

  return { engines, ribbonPresetId };
}

/** Wraps a live LEGO editor page behind the environment-agnostic {@link GremlinTarget} interface. */
function createBrowserGremlinTarget(paint: PaintPage, ribbonPresetId?: string): GremlinTarget {
  const { page } = paint;
  let storageFaultArmed = false;
  let storageFaultCount = 0;
  let hasClipboard = false;
  let lastMutationDirty = false;
  let activePreset = 'builtin:soft-round';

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

        // Guard precondition-sensitive operators when ddmin drops setup steps during shrinking.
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

          if (!state.activePaintable || state.activeTarget !== 'layer' || !active || active.kind !== 'raster' || active.hasMask) {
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

  const stroke = async (action: GremlinStrokeAction) => {
    const canPaint = await page.evaluate(
      ({ engineId }) => {
        const debug = window.__paintDebug!;
        const state = debug.getState();
        const transformActive = debug.listOperators().some((op) => op.id === 'transform.confirm' && op.enabled);
        if (!state.activePaintable || transformActive) {
          return false;
        }

        if (state.activeTarget === 'mask' && engineId !== 'round') {
          return false;
        }

        return true;
      },
      { engineId: action.engine.id }
    );

    if (!canPaint || action.points.length === 0) {
      return { applied: false, skippedReason: 'Active target is not paintable for this engine.' };
    }

    const desiredTool = action.tool ?? 'brush';
    const desiredPreset =
      action.engine.id === 'ribbon' && ribbonPresetId
        ? ribbonPresetId
        : desiredTool === 'eraser'
          ? 'builtin:eraser'
          : 'builtin:soft-round';

    await page.evaluate(
      async ({ tool, preset, currentPreset }) => {
        const debug = window.__paintDebug!;
        if (preset !== currentPreset) {
          await debug.dispatch('brush.choosePreset', { id: preset });
        }

        if (debug.getState().tool !== tool) {
          await debug.dispatch('tool.choose', { tool });
        }

        await debug.waitSettled({ persisted: false });
      },
      { tool: desiredTool, preset: desiredPreset, currentPreset: activePreset }
    );
    activePreset = desiredPreset;

    await page.evaluate(
      ({ points, pointerType }) =>
        window.__paintDebug!.synthStroke({
          points: points.map((point) => ({ ...point })),
          pointerType,
          coordinates: 'canvas'
        }),
      { points: action.points, pointerType: action.pointerType ?? 'pen' }
    );

    lastMutationDirty = true;
    await settle(storageFaultArmed);
    return { applied: true };
  };

  const fault = async (kind: 'storage-error') => {
    storageFaultCount++;
    paint.expectErrors([{ message: injectedStorageErrorMessage }]);
    await page.evaluate((faultKind) => window.__paintDebug!.injectFault(faultKind), kind);
    storageFaultArmed = true;
  };

  const flushPendingFault = async () => {
    if (!storageFaultArmed) {
      return;
    }

    if (!lastMutationDirty) {
      // Trigger one benign layer rename/opacity round-trip or wait so the armed one-shot fault is consumed and verified.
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
    await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const exported = await debug.exportPaintFile();
      await debug.loadPaintFile(exported);
    });
    await settle(true);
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
    // One injected checkpoint failure emits both a background runtime error and a rejected settle probe.
    const unexpectedTraceErrors = trace.errors.filter(
      (entry) => !(storageFaultCount > 0 && entry.message === injectedStorageErrorMessage)
    );

    return {
      pageErrors: [...paint.pageErrors],
      consoleErrors: [...paint.consoleErrors],
      gpuErrors: trace.gpuErrors,
      traceErrors: unexpectedTraceErrors
    };
  };

  const memory = async () => {
    const snapshot = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      const tileHashes = await debug.getLayerTileHashes();
      const telemetry = debug.getTelemetry?.();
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
      ...snapshot,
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
    undoAll,
    redoAll,
    errors,
    memory,
    diagnostics
  };
}

function mutatesDocument(id: string): boolean {
  return (
    (id.startsWith('layer.') && id !== 'layer.select' && id !== 'layer.setMaskOverlay' && id !== 'layer.setMaskPaint') ||
    id === 'history.undo' ||
    id === 'history.redo' ||
    id === 'selection.cut' ||
    id === 'selection.paste' ||
    id === 'selection.delete' ||
    id === 'transform.confirm'
  );
}

const injectedStorageErrorMessage = 'Injected Paint storage write failure.';
const maxHistoryWalk = 512;
