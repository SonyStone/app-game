import { AsyncLocalStorage } from 'node:async_hooks';
import { prepareAbrBrush } from '@app-game/abr-paint/preset';
import { createBrushResources } from '@app-game/abr-paint/resources';
import { percent, pixels } from '@app-game/abr-parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { defaultBrush, TILE_SIZE, type Brush, type Dab } from '../brush';
import { defaultCamera, type Camera } from '../camera';
import { abrBrush } from '../composition/abrBrushEngine';
import { createAbrProcessor } from '../composition/abrStrokeProcessor';
import type { PaintStorage, RendererFactory } from '../composition/contracts';
import { createMemoryStorage } from '../composition/memoryStorage';
import { ribbonBrush } from '../composition/ribbonBrushEngine';
import { roundBrush } from '../composition/roundBrushEngine';
import { symmetryFeature } from '../composition/symmetryFeature';
import { defaultPaintSymmetry } from '../symmetry';
import type { DebugProbe, DebugProbeReply, LayerTileHashes } from '../debugProtocol';
import { createPaintRuntime } from '../paintRuntime';
import { createDocument, type BlendMode, type GroupBlendMode, type TileChange } from '../document';
import type { PaintCommand, PaintEvent, StateEvent } from '../protocol';
import { toBase64 } from '../storage';
import { studioProcessors } from '../strokeProcessors';
import { TILE_BYTES } from '../tilePixels';
import { buildFailureBundle, defaultCanvasTarget, gremlinStartDocumentFile, parseFailureBundle } from './bundle';
import {
  checkGremlinInvariants,
  defaultBrushEngines,
  generateGremlinSequence,
  replayGremlinBundle,
  runGremlinSequence,
  runGremlinSession,
  shrinkGremlinFailure,
  violationFingerprint,
  type GremlinAction,
  type GremlinBrushEngineSpec,
  type GremlinDispatchOutcome,
  type GremlinOperatorDescriptor,
  type GremlinStrokeAction,
  type GremlinTarget,
  type GremlinTargetErrors,
  type GremlinTargetState
} from './gremlin';

const sampleOperators: readonly GremlinOperatorDescriptor[] = [
  { id: 'tool.choose', enabled: true, gremlin: { weight: 3, samples: [{ tool: 'brush' }, { tool: 'eraser' }, { tool: 'lasso' }] } },
  { id: 'tool.toggle', enabled: true, gremlin: { weight: 2, samples: [{ tool: 'eraser' }, { tool: 'lasso' }] } },
  { id: 'layer.add', enabled: true, gremlin: { weight: 4, adds: 'layer' } },
  { id: 'layer.addGroup', enabled: true, gremlin: { weight: 2, adds: 'group' } },
  { id: 'layer.duplicate', enabled: true, gremlin: { weight: 2, adds: 'layer' } },
  { id: 'layer.delete', enabled: false, gremlin: { weight: 3 } },
  { id: 'layer.mergeDown', enabled: false, gremlin: { weight: 3 } },
  { id: 'layer.moveUp', enabled: false, gremlin: { weight: 2 } },
  { id: 'layer.moveDown', enabled: false, gremlin: { weight: 2 } },
  { id: 'layer.setVisibility', enabled: true, gremlin: { weight: 3, samples: [{ visible: true }, { visible: false }] } },
  { id: 'layer.setOpacity', enabled: true, gremlin: { weight: 3, samples: [{ opacity: 0 }, { opacity: 0.5 }, { opacity: 1 }] } },
  { id: 'layer.setBlend', enabled: true, gremlin: { weight: 3, samples: [{ blend: 'normal' }, { blend: 'multiply' }] } },
  { id: 'layer.addMask', enabled: true, gremlin: { weight: 3, mask: 'missing' } },
  { id: 'layer.deleteMask', enabled: true, gremlin: { weight: 2, mask: 'present' } },
  { id: 'layer.applyMask', enabled: true, gremlin: { weight: 2, mask: 'raster' } },
  { id: 'layer.toggleLinearBlending', enabled: true, gremlin: { weight: 1 } },
  { id: 'history.undo', enabled: true, gremlin: { weight: 4, history: 'undo' } },
  { id: 'history.redo', enabled: true, gremlin: { weight: 3, history: 'redo' } },
  { id: 'brush.setSize', enabled: true, gremlin: { weight: 2, samples: [{ size: 4 }, { size: 28 }, { size: 96 }] } },
  { id: 'brush.setOpacity', enabled: true, gremlin: { weight: 2, samples: [{ opacity: 0 }, { opacity: 0.5 }, { opacity: 1 }] } },
  { id: 'color.set', enabled: true, gremlin: { weight: 2, samples: [{ color: '#e8590c' }, { color: '#1971c2' }] } },
  { id: 'symmetry.toggle', enabled: true, gremlin: { weight: 1 } },
  { id: 'file.download', enabled: true }
];

describe('generateGremlinSequence', () => {
  it('is deterministic for a given seed and only dispatches enabled fuzz-safe operators', () => {
    const first = generateGremlinSequence({
      seed: 2026,
      length: 60,
      operators: sampleOperators,
      includeFaults: true
    });
    const second = generateGremlinSequence({
      seed: 2026,
      length: 60,
      operators: sampleOperators,
      includeFaults: true
    });

    expect(first).toEqual(second);

    const enabledIds = new Set(sampleOperators.filter((op) => op.enabled).map((op) => op.id));
    for (const action of first) {
      if (action.kind === 'dispatch') {
        expect(enabledIds.has(action.id), `Unexpected disabled operator ${action.id}`).toBe(true);
        expect(action.id).not.toBe('file.download');
      }
    }
  });

  it('supports adding brush engines purely via data and respects supportsEraser=false', () => {
    const customEngines: readonly GremlinBrushEngineSpec[] = [
      ...defaultBrushEngines,
      { id: 'charcoal', settings: { grain: 0.7 }, weight: 4, supportsEraser: false }
    ];
    const sequence = generateGremlinSequence({
      seed: 99,
      length: 80,
      operators: sampleOperators,
      engines: customEngines,
      strokeProbability: 0.8
    });

    const strokes = sequence.filter((action): action is GremlinStrokeAction => action.kind === 'stroke');
    const enginesSeen = new Set(strokes.map((action) => action.engine.id));
    expect(enginesSeen.has('round')).toBe(true);
    expect(enginesSeen.has('abr')).toBe(true);
    expect(enginesSeen.has('ribbon')).toBe(true);
    expect(enginesSeen.has('charcoal')).toBe(true);
    for (const stroke of strokes) {
      if (stroke.engine.id === 'charcoal') {
        expect(stroke.tool).toBe('brush');
      }
    }
  });
});

describe('headless paint-core runtime gremlin fuzzing', () => {
  const seeds = [101, 202, 303, 404, 505] as const;

  afterEach(() => {
    resetConsoleCapture();
    vi.restoreAllMocks();
  });

  it.each(seeds)('preserves all invariants across a seeded session (seed=%i)', async (seed) => {
    const harness = await createHeadlessRuntimeTarget();
    try {
      const result = await runGremlinSession(harness.target, {
        seed,
        steps: 40,
        engines: defaultBrushEngines,
        strokeProbability: 0.45,
        includeFaults: true,
        faultProbability: 0.06,
        requireNonZeroUndo: true,
        // Headless runs on a CPU renderer double with no GPU buffer allocations, so only tile budgets apply here.
        budget: {
          maxTiles: 256,
          maxTileBytes: 256 * TILE_BYTES
        }
      });

      expect(result.violations).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.actions).toHaveLength(40);
      expect(result.undoSteps).toBeGreaterThan(0);
      expect(result.redoSteps).toBe(result.undoSteps);
      expect(result.strokeStats.byEngine.round ?? 0).toBeGreaterThan(0);
      expect(result.strokeStats.byEngine.abr ?? 0).toBeGreaterThan(0);
      expect(result.strokeStats.byEngine.ribbon ?? 0).toBeGreaterThan(0);
      expect(result.strokeStats.bySolver.round ?? 0).toBeGreaterThan(0);
      expect(result.strokeStats.bySolver.abr ?? 0).toBeGreaterThan(0);
      expect(result.strokeStats.bySolver.ribbon ?? 0).toBeGreaterThan(0);
      expect(result.strokeStats.sampledAbrStrokes).toBe(result.strokeStats.byEngine.abr);
      expect(result.documentHash).toMatch(/^[0-9a-f]{16}$/);
    } finally {
      harness.dispose();
    }
  });

  it('replays identical sequences deterministically for the same seed', async () => {
    const firstHarness = await createHeadlessRuntimeTarget();
    const secondHarness = await createHeadlessRuntimeTarget();

    try {
      const first = await runGremlinSession(firstHarness.target, {
        seed: 4242,
        steps: 25,
        engines: defaultBrushEngines
      });
      const second = await runGremlinSession(secondHarness.target, {
        seed: 4242,
        steps: 25,
        engines: defaultBrushEngines
      });

      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      expect(first.actions).toEqual(second.actions);
      expect(first.documentHash).toBe(second.documentHash);
    } finally {
      firstHarness.dispose();
      secondHarness.dispose();
    }
  });

  it('detects invariant violations and shrinks an injected failure into a replayable bundle', async () => {
    const initialHarness = await createHeadlessRuntimeTarget();
    let originalActions: readonly GremlinAction[] = [];

    try {
      const run = await runGremlinSession(initialHarness.target, {
        seed: 808,
        steps: 24,
        engines: defaultBrushEngines,
        checkUndoRedo: false,
        checkSaveReload: false
      });
      originalActions = [
        ...run.actions.slice(0, 6),
        { kind: 'dispatch', id: 'layer.add' },
        ...run.actions.slice(6, 14),
        {
          kind: 'stroke',
          engine: { id: 'ribbon', settings: { nibAngle: 30, nibAspect: 0.25 } },
          tool: 'brush',
          pointerType: 'pen',
          points: [
            { x: 96, y: 96, pressure: 0.8, time: 0 },
            { x: 140, y: 120, pressure: 0.9, time: 16 }
          ]
        },
        ...run.actions.slice(14)
      ];
    } finally {
      initialHarness.dispose();
    }

    const activeHarnesses: HeadlessRuntimeHarness[] = [];
    const customCheck = (_target: GremlinTarget, actions: readonly GremlinAction[]) => {
      let sawAdd = false;
      for (const action of actions) {
        if (action.kind === 'dispatch' && action.id === 'layer.add') {
          sawAdd = true;
        } else if (sawAdd && action.kind === 'stroke' && action.engine.id === 'ribbon') {
          return 'Injected invariant failure: layer.add followed by ribbon stroke.';
        }
      }

      return undefined;
    };

    try {
      const shrunk = await shrinkGremlinFailure({
        seed: 808,
        actions: originalActions,
        createTarget: async () => {
          const harness = await createHeadlessRuntimeTarget();
          activeHarnesses.push(harness);
          return harness.target;
        },
        runOptions: {
          checkUndoRedo: false,
          checkSaveReload: false,
          customCheck
        }
      });

      expect(shrunk.shrink.reproduced).toBe(true);
      expect(shrunk.shrink.reduced).toBe(true);
      expect(shrunk.bundle.actions.sequence).toHaveLength(2);
      expect(shrunk.bundle.actions.sequence[0]).toEqual({ kind: 'dispatch', id: 'layer.add' });
      expect(shrunk.bundle.actions.sequence[1]).toMatchObject({ kind: 'stroke', engine: { id: 'ribbon' } });

      const parsed = parseFailureBundle(JSON.stringify(shrunk.bundle));
      const replayHarness = await createHeadlessRuntimeTarget();
      activeHarnesses.push(replayHarness);
      const replayed = await replayGremlinBundle(replayHarness.target, parsed, {
        checkUndoRedo: false,
        checkSaveReload: false,
        customCheck
      });
      expect(replayed.ok).toBe(false);
      expect(replayed.violations.some((violation) => violation.kind === 'custom')).toBe(true);
    } finally {
      for (const harness of activeHarnesses) {
        harness.dispose();
      }
    }
  });

  it('flags error channels, STRICT_READ_UNTRACKED, memory budgets, and hash mismatches', async () => {
    let reloadDiverges = false;
    let hashCounter = 0;

    const brokenTarget: GremlinTarget = {
      listOperators: () => [],
      dispatch: () => ({ status: 'committed', requestId: crypto.randomUUID() }),
      stroke: () => {},
      documentHash: () => {
        if (reloadDiverges) {
          return `hash-${++hashCounter}`;
        }

        return 'stable-hash';
      },
      saveAndReload: () => {
        reloadDiverges = true;
      },
      undoAll: () => 2,
      redoAll: () => 1,
      errors: () => ({
        pageErrors: ['Uncaught ReferenceError: boom'],
        consoleErrors: ['STRICT_READ_UNTRACKED detected in component', 'Ordinary console error'],
        gpuErrors: [{ code: 'validation', message: 'Invalid bind group' }],
        traceErrors: [{ message: 'Runtime failure' }]
      }),
      memory: () => ({ tileCount: 20, tileBytes: 20 * TILE_BYTES, gpuBytes: 50_000_000 })
    };

    const report = await checkGremlinInvariants(brokenTarget, {
      budget: { maxTiles: 10, maxTileBytes: 10 * TILE_BYTES, maxGpuBytes: 10_000_000 }
    });

    expect(report.ok).toBe(false);
    const kinds = new Set(report.violations.map((violation) => violation.kind));
    expect(kinds.has('page-error')).toBe(true);
    expect(kinds.has('strict-read-untracked')).toBe(true);
    expect(kinds.has('console-error')).toBe(true);
    expect(kinds.has('gpu-error')).toBe(true);
    expect(kinds.has('trace-error')).toBe(true);
    expect(kinds.has('memory-budget')).toBe(true);
    expect(kinds.has('undo-redo-mismatch')).toBe(true);
    expect(kinds.has('save-reload-mismatch')).toBe(true);
  });

  it('flags missing gpuBytes telemetry, skipped strokes, engine mismatches, and zero-undo walks', async () => {
    const faultyTarget: GremlinTarget = {
      listOperators: () => [],
      dispatch: () => ({ status: 'committed', requestId: crypto.randomUUID() }),
      stroke: (action) =>
        action.engine.id === 'abr'
          ? { applied: false, skippedReason: 'Sampled ABR brush unavailable.' }
          : { applied: true, actualEngine: 'round' },
      documentHash: () => '0123456789abcdef',
      saveAndReload: () => {},
      undoAll: () => 0,
      redoAll: () => 0,
      errors: () => ({ pageErrors: [], consoleErrors: [], gpuErrors: [], traceErrors: [] }),
      memory: () => ({ tileCount: 1, tileBytes: TILE_BYTES })
    };

    const result = await runGremlinSequence(
      faultyTarget,
      [
        {
          kind: 'stroke',
          engine: { id: 'abr', settings: {} },
          points: [{ x: 10, y: 10, pressure: 0.5, time: 0 }]
        },
        {
          kind: 'stroke',
          engine: { id: 'ribbon', settings: { nibAngle: 30, nibAspect: 0.25 } },
          points: [{ x: 20, y: 20, pressure: 0.5, time: 0 }]
        }
      ],
      {
        stopOnError: false,
        requireNonZeroUndo: true,
        budget: { maxGpuBytes: 10_000_000 }
      }
    );

    expect(result.ok).toBe(false);
    expect(result.violations.filter((v) => v.kind === 'stroke-error')).toHaveLength(2);
    expect(result.violations.some((v) => v.kind === 'memory-budget' && v.message.includes('no gpuBytes'))).toBe(true);
    expect(result.violations.some((v) => v.kind === 'undo-redo-mismatch' && v.message.includes('0 undo steps'))).toBe(
      true
    );
  });

  it('captures real console.error and STRICT_READ_UNTRACKED console.warn emitted during headless runtime execution', async () => {
    const errorHarness = await createHeadlessRuntimeTarget({
      onStrokeBegin: () => {
        console.error('Injected runtime console error during stroke');
      }
    });

    try {
      const result = await runGremlinSequence(
        errorHarness.target,
        [
          {
            kind: 'stroke',
            engine: { id: 'round', settings: {} },
            tool: 'brush',
            pointerType: 'pen',
            points: [{ x: 50, y: 50, pressure: 0.8, time: 0 }]
          }
        ],
        { checkUndoRedo: false, checkSaveReload: false }
      );

      expect(result.ok).toBe(false);
      expect(
        result.violations.some(
          (v) => v.kind === 'console-error' && v.message.includes('Injected runtime console error during stroke')
        )
      ).toBe(true);
    } finally {
      errorHarness.dispose();
    }

    const strictHarness = await createHeadlessRuntimeTarget({
      onStrokeBegin: () => {
        console.warn('STRICT_READ_UNTRACKED: reactive read outside tracking scope');
      }
    });

    try {
      const result = await runGremlinSequence(
        strictHarness.target,
        [
          {
            kind: 'stroke',
            engine: { id: 'round', settings: {} },
            tool: 'brush',
            pointerType: 'pen',
            points: [{ x: 60, y: 60, pressure: 0.8, time: 0 }]
          }
        ],
        { checkUndoRedo: false, checkSaveReload: false }
      );

      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.kind === 'strict-read-untracked')).toBe(true);
    } finally {
      strictHarness.dispose();
    }
  });

  it('restores bundle.startDocument before replaying actions and projects viewport recording coordinates', async () => {
    const harness = await createHeadlessRuntimeTarget();
    try {
      const startDocument = await harness.exportStartDocument();
      const strokeAction: GremlinStrokeAction = {
        kind: 'stroke',
        engine: { id: 'round', settings: {} },
        tool: 'brush',
        pointerType: 'pen',
        points: [
          { x: 40, y: 40, pressure: 0.6, time: 0 },
          { x: 90, y: 70, pressure: 0.8, time: 16 }
        ]
      };

      const baseline = await runGremlinSequence(harness.target, [strokeAction], {
        checkUndoRedo: false,
        checkSaveReload: false
      });
      expect(baseline.ok).toBe(true);

      const bundle = buildFailureBundle({
        seed: 77,
        originalLength: 1,
        sequence: [strokeAction],
        violations: [],
        startDocument,
        canvasOffset: { left: 120, top: 48 }
      });

      expect(bundle.startDocument).toBe(startDocument);
      expect(bundle.recording.files.document).toBe(gremlinStartDocumentFile);
      const pointerEvents = bundle.recording.events.filter((entry) => entry.kind === 'pointer');
      expect(pointerEvents[0]).toMatchObject({
        type: 'pointerdown',
        clientX: 160,
        clientY: 88,
        target: defaultCanvasTarget
      });
      expect(pointerEvents.at(-1)).toMatchObject({
        type: 'pointerup',
        clientX: 210,
        clientY: 118,
        target: defaultCanvasTarget
      });

      // Dirty the document with extra edits, then replay the bundle and confirm startDocument resets the baseline.
      await harness.target.dispatch('layer.add');
      const dirtyHash = await harness.target.documentHash();
      expect(dirtyHash).not.toBe(baseline.documentHash);

      const parsed = parseFailureBundle(JSON.stringify(bundle));
      const replayed = await replayGremlinBundle(harness.target, parsed, {
        checkUndoRedo: false,
        checkSaveReload: false
      });
      expect(replayed.ok).toBe(true);
      expect(replayed.documentHash).toBe(baseline.documentHash);
    } finally {
      harness.dispose();
    }
  });

  it('replays a standalone sequence cleanly with runGremlinSequence', async () => {
    const harness = await createHeadlessRuntimeTarget();
    try {
      const actions: GremlinAction[] = [
        { kind: 'dispatch', id: 'layer.add' },
        {
          kind: 'stroke',
          engine: { id: 'round', settings: {} },
          tool: 'brush',
          pointerType: 'pen',
          points: [
            { x: 40, y: 40, pressure: 0.5, time: 0 },
            { x: 100, y: 90, pressure: 0.9, time: 16 }
          ]
        },
        { kind: 'dispatch', id: 'layer.addMask' },
        {
          kind: 'stroke',
          engine: { id: 'round', settings: {} },
          tool: 'brush',
          pointerType: 'pen',
          points: [
            { x: 50, y: 50, pressure: 0.7, time: 0 },
            { x: 90, y: 80, pressure: 0.8, time: 16 }
          ]
        },
        { kind: 'dispatch', id: 'layer.applyMask' },
        {
          kind: 'stroke',
          engine: { id: 'ribbon', settings: { nibAngle: 30, nibAspect: 0.25 } },
          tool: 'brush',
          pointerType: 'pen',
          points: [
            { x: 60, y: 60, pressure: 0.7, time: 0 },
            { x: 110, y: 95, pressure: 0.8, time: 16 }
          ]
        },
        { kind: 'dispatch', id: 'layer.mergeDown' }
      ];

      const result = await runGremlinSequence(harness.target, actions);
      expect(result.violations).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.undoSteps).toBeGreaterThan(0);
    } finally {
      harness.dispose();
    }
  });

  it('fails the run when an operation refuses generated parameters', async () => {
    const harness = await createHeadlessRuntimeTarget();
    try {
      const dispatch = async (): Promise<GremlinDispatchOutcome> => ({
        status: 'refused', code: 'invalid-params', requestId: 'generated', reason: 'Opacity must be at most 1.'
      });
      const result = await runGremlinSequence(
        { ...harness.target, dispatch },
        [{ kind: 'dispatch', id: 'layer.setOpacity', params: { opacity: 1.2 } }],
        { checkUndoRedo: false, checkSaveReload: false }
      );

      expect(result.ok).toBe(false);
      expect(result.violations).toContainEqual(expect.objectContaining({
        kind: 'dispatch-error', message: expect.stringContaining('Opacity must be at most 1.')
      }));
    } finally {
      harness.dispose();
    }
  });

  it('rejects unknown brush engines and treats rejected stroke receipts as violations', async () => {
    const harness = await createHeadlessRuntimeTarget();
    try {
      const unknownResult = await runGremlinSequence(
        harness.target,
        [
          {
            kind: 'stroke',
            engine: { id: 'nonexistent-engine', settings: {} },
            tool: 'brush',
            pointerType: 'pen',
            points: [
              { x: 40, y: 40, pressure: 0.7, time: 0 },
              { x: 80, y: 60, pressure: 0.8, time: 16 }
            ]
          }
        ],
        { checkUndoRedo: false, checkSaveReload: false }
      );

      expect(unknownResult.ok).toBe(false);
      expect(unknownResult.violations.some((violation) => violation.kind === 'stroke-error')).toBe(true);
      expect(unknownResult.strokeStats.bySolver.round ?? 0).toBe(0);
    } finally {
      harness.dispose();
    }
  });

  it('matches shrink failures narrowly by fingerprint and preserves at least one history step for history failures', async () => {
    let sawEdit = false;
    let sawFault = false;
    const actions: GremlinAction[] = [
      { kind: 'dispatch', id: 'brush.setSize', params: { size: 24 } },
      { kind: 'dispatch', id: 'layer.add' },
      { kind: 'dispatch', id: 'color.set', params: { color: '#1971c2' } },
      { kind: 'fault', fault: 'storage-error' },
      { kind: 'dispatch', id: 'camera.toggleMirror' }
    ];

    const shrunk = await shrinkGremlinFailure({
      seed: 1234,
      actions,
      createTarget: () => {
        sawEdit = false;
        sawFault = false;
        let reloaded = false;
        return {
          listOperators: () => [],
          dispatch: (id) => {
            if (id === 'layer.add') {
              sawEdit = true;
            }

            return { status: 'committed', requestId: crypto.randomUUID() };
          },
          stroke: () => ({ applied: true, actualEngine: 'round', solverId: 'round' }),
          fault: () => {
            sawFault = true;
          },
          documentHash: () => (sawEdit && !(reloaded && sawFault) ? '1111111111111111' : '0000000000000000'),
          saveAndReload: () => {
            reloaded = true;
          },
          undoAll: () => (sawEdit ? 1 : 0),
          redoAll: (steps) => steps,
          errors: () => ({ pageErrors: [], consoleErrors: [], gpuErrors: [], traceErrors: [] }),
          memory: () => ({ tileCount: 1, tileBytes: TILE_BYTES })
        };
      },
      runOptions: { checkUndoRedo: true, checkSaveReload: true }
    });

    expect(shrunk.shrink.reproduced).toBe(true);
    expect(shrunk.shrink.reduced).toBe(true);
    expect(shrunk.bundle.actions.sequence).toEqual([
      { kind: 'dispatch', id: 'layer.add' },
      { kind: 'fault', fault: 'storage-error' }
    ]);
    expect(shrunk.bundle.actions.violations.map(violationFingerprint)).toContain(
      'save-reload-mismatch:Storage save/reload round-trip diverged (before=<hash>, after=<hash>).'
    );

    // Narrow fingerprint must distinguish two different trace-error messages instead of matching by broad kind.
    expect(
      violationFingerprint({ kind: 'trace-error', message: 'Runtime error: Disk full' })
    ).not.toBe(
      violationFingerprint({ kind: 'trace-error', message: 'Runtime error: Storage write failed' })
    );
  });

  it('isolates overlapping console collectors and cleans up capture when init fails', async () => {
    const first = await createHeadlessRuntimeTarget({
      onStrokeBegin: () => {
        console.error('Error only from first harness');
      }
    });
    const second = await createHeadlessRuntimeTarget();

    try {
      const firstResult = await runGremlinSequence(
        first.target,
        [
          {
            kind: 'stroke',
            engine: { id: 'round', settings: {} },
            tool: 'brush',
            pointerType: 'pen',
            points: [{ x: 30, y: 30, pressure: 0.7, time: 0 }]
          }
        ],
        { checkUndoRedo: false, checkSaveReload: false }
      );
      const secondResult = await runGremlinSequence(
        second.target,
        [
          {
            kind: 'stroke',
            engine: { id: 'round', settings: {} },
            tool: 'brush',
            pointerType: 'pen',
            points: [{ x: 30, y: 30, pressure: 0.7, time: 0 }]
          }
        ],
        { checkUndoRedo: false, checkSaveReload: false }
      );

      expect(firstResult.ok).toBe(false);
      expect(firstResult.violations.some((v) => v.message.includes('Error only from first harness'))).toBe(true);
      expect(secondResult.ok).toBe(true);
      expect(secondResult.violations).toEqual([]);
    } finally {
      first.dispose();
      second.dispose();
    }

    const listenersBefore = process.listenerCount('unhandledRejection');
    await expect(
      createHeadlessRuntimeTarget({ failInit: true })
    ).rejects.toThrow('Injected headless init failure');
    expect(process.listenerCount('unhandledRejection')).toBe(listenersBefore);
    expect(activeConsoleCollectors.size).toBe(0);
  });
});

type HeadlessRuntimeHarness = {
  readonly target: GremlinTarget;
  readonly exportStartDocument: () => Promise<string>;
  readonly dispose: () => void;
};

type HeadlessRuntimeOptions = {
  readonly onStrokeBegin?: (brush: Brush, solver: string) => void;
  readonly failInit?: boolean;
};

/**
 * Mounts the real `paintRuntime` with `createDocument({ paged: true })`, `createMemoryStorage()`, real brush engines
 * (`round`, sampled `abr`, `ribbon`), a CPU tile-stamping renderer double, and live console/rejection capture.
 */
async function createHeadlessRuntimeTarget(options: HeadlessRuntimeOptions = {}): Promise<HeadlessRuntimeHarness> {
  const consoleCapture = attachConsoleCapture();
  let application: ReturnType<typeof createPaintRuntime> | undefined;
  // Drop the handle before teardown runs so a late `send` cannot move the camera or schedule a frame after dispose.
  const dispose = () => {
    consoleCapture.release();
    const disposed = application;
    application = undefined;
    disposed?.terminate();
  };

  try {
    if (options.failInit) {
      throw new Error('Injected headless init failure');
    }

    const memoryStorage = createMemoryStorage();
    const baseStorage = await memoryStorage('gremlin-headless');
    let failNextSave = false;
    const expectedErrors: string[] = [];
    const runtimeErrors: PaintEvent[] = [];
    const gpuErrors: PaintEvent[] = [];
    const committedTiles = new Map<string, Map<string, Uint8Array>>();

    const storage: PaintStorage = {
      ...baseStorage,
      async save(snapshot) {
        if (failNextSave) {
          failNextSave = false;
          throw new Error(injectedStorageErrorMessage);
        }

        return baseStorage.save(snapshot);
      },
      injectCheckpointFailure: () => {
        failNextSave = true;
      }
    };

    const sampledAbrPreset = buildSampledAbrPreset();
    const sampledAbrResourceId = sampledAbrPreset.resources[0]?.id;
    let strokeLayerId = '';
    let strokeBrush: Brush = defaultBrush();
    let strokeSolver = 'round';
    let strokeDabs: Dab[] = [];

    const renderer = createRendererDouble({
      supportsPaintRound: true,
      begin: vi.fn((layerId: string, activeBrush: Brush, solver?: string) => {
        strokeLayerId = layerId;
        strokeBrush = activeBrush;
        strokeSolver = solver ?? 'round';
        strokeDabs = [];
        options.onStrokeBegin?.(activeBrush, strokeSolver);
      }),
      paint: vi.fn(async (dabs: Dab[]) => {
        strokeDabs.push(...dabs);
      }),
      finish: vi.fn(async (): Promise<TileChange[]> => {
        if (!strokeLayerId || strokeDabs.length === 0) {
          return [];
        }

        const layerTiles = committedTiles.get(strokeLayerId) ?? new Map<string, Uint8Array>();
        committedTiles.set(strokeLayerId, layerTiles);
        const changesByKey = new Map<string, TileChange>();
        const rgb = parseHexColor(strokeBrush.color);

        for (const dab of strokeDabs) {
          const tx = Math.floor(dab.x / TILE_SIZE);
          const ty = Math.floor(dab.y / TILE_SIZE);
          const key = `${tx},${ty}`;
          const existing = changesByKey.get(key);
          const before = existing ? existing.before : layerTiles.get(key);
          const after =
            existing?.after instanceof Uint8Array
              ? existing.after
              : before instanceof Uint8Array
                ? new Uint8Array(before)
                : new Uint8Array(TILE_BYTES);

          const lx = Math.max(0, Math.min(TILE_SIZE - 1, Math.floor(dab.x - tx * TILE_SIZE)));
          const ly = Math.max(0, Math.min(TILE_SIZE - 1, Math.floor(dab.y - ty * TILE_SIZE)));
          const offset = (ly * TILE_SIZE + lx) * 4;
          if (strokeBrush.tool === 'eraser') {
            after[offset] = 0;
            after[offset + 1] = 0;
            after[offset + 2] = 0;
            after[offset + 3] = 0;
          } else {
            const dabFlow = typeof dab.flow === 'number' && Number.isFinite(dab.flow) ? dab.flow : 0.5;
            const alpha = Math.max(1, Math.min(255, Math.round(dabFlow * 255)));
            after[offset] = Math.round((rgb[0] * alpha) / 255);
            after[offset + 1] = Math.round((rgb[1] * alpha) / 255);
            after[offset + 2] = Math.round((rgb[2] * alpha) / 255);
            after[offset + 3] = alpha;
          }

          changesByKey.set(key, { layerId: strokeLayerId, key, before, after });
        }

        for (const [key, change] of changesByKey) {
          if (change.after instanceof Uint8Array) {
            layerTiles.set(key, change.after);
          } else {
            layerTiles.delete(key);
          }
        }

        return [...changesByKey.values()];
      }),
      restore: vi.fn((restored: readonly { layerId: string; key: string; pixels?: Uint8Array }[]) => {
        for (const entry of restored) {
          const layerTiles = committedTiles.get(entry.layerId) ?? new Map<string, Uint8Array>();
          committedTiles.set(entry.layerId, layerTiles);
          if (entry.pixels) {
            layerTiles.set(entry.key, new Uint8Array(entry.pixels));
          } else {
            layerTiles.delete(entry.key);
          }
        }
      }),
      stats: () => {
        let tiles = 0;
        for (const layerTiles of committedTiles.values()) {
          tiles += layerTiles.size;
        }

        return { gpuBytes: tiles * TILE_BYTES, residentTiles: tiles };
      }
    });

    const events: PaintEvent[] = [];
    const waiters = new Set<() => void>();
    let latestState: StateEvent | undefined;
    let requestCounter = 0;
    let tool: 'brush' | 'eraser' | 'lasso' = 'brush';
    let brush: Brush = defaultBrush();
    let camera: Camera = defaultCamera();
    let symmetryMode: 'off' | 'vertical' | 'horizontal' | 'dual' | 'radial' = 'off';

    application = createPaintRuntime(
      (event) => {
        events.push(event);
        if (event.type === 'state') {
          latestState = event;
        }

        if (event.type === 'error') {
          if (event.code !== undefined) {
            gpuErrors.push(event);
          } else {
            runtimeErrors.push(event);
          }
        }

        for (const wake of waiters) {
          wake();
        }
      },
      () => {},
      {
        document: () => createDocument({ paged: true }),
        storage: async () => storage,
        renderer: (async () => renderer) as unknown as RendererFactory,
        processors: { ...studioProcessors, abr: createAbrProcessor },
        selectProcessor: (current) =>
          current.engine?.id === 'abr' &&
          (current.engine.settings as { placement?: string } | undefined)?.placement !== 'paint-distance-v1' &&
          current.stroke.mode !== 'none'
            ? 'abr'
            : current.stroke.mode,
        engines: {
          [roundBrush.id]: roundBrush.engine,
          eraser: roundBrush.engine,
          [abrBrush.id]: abrBrush.engine,
          [ribbonBrush.id]: ribbonBrush.engine
        },
        selectEngine: (current) => {
          if (current.engine?.id === 'ribbon') {
            return 'ribbon';
          }

          if (current.engine?.id === 'abr') {
            return 'abr';
          }

          return current.tool === 'eraser' ? 'eraser' : 'round';
        },
        resources: createBrushResources,
        features: [symmetryFeature],
        edits: []
      }
    );

    const waitForEvent = <Match extends PaintEvent>(
      fromIndex: number,
      predicate: (event: PaintEvent) => event is Match
    ): Promise<Match> =>
      new Promise<Match>((resolve, reject) => {
        const check = () => {
          for (let index = fromIndex; index < events.length; index++) {
            const entry = events[index]!;
            if (predicate(entry)) {
              cleanup();
              resolve(entry);
              return;
            }
          }
        };

        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('Timed out waiting for headless PaintRuntime event.'));
        }, 4_000);

        const cleanup = () => {
          clearTimeout(timer);
          waiters.delete(check);
        };

        waiters.add(check);
        check();
      });

    const runScoped = <Result,>(fn: () => Result): Result => consoleScope.run(consoleCapture.collector, fn);

    const send = (command: PaintCommand) => runScoped(() => application?.send(command));

    const sendProbe = async <Kind extends DebugProbe['kind']>(
      probe: Extract<DebugProbe, { kind: Kind }>
    ): Promise<Extract<DebugProbeReply, { kind: Kind }>> => {
      const requestId = `probe-${++requestCounter}`;
      const start = events.length;
      send({ type: 'debug-probe', requestId, probe });
      const reply = await waitForEvent(
        start,
        (event): event is Extract<PaintEvent, { type: 'debug-probed' }> =>
          event.type === 'debug-probed' && event.requestId === requestId
      );
      if (!reply.result.ok) {
        throw new Error(reply.result.error);
      }

      return reply.result.value as Extract<DebugProbeReply, { kind: Kind }>;
    };

    const settle = async (persisted = true) => {
      try {
        await sendProbe({ kind: 'settle', persisted });
      } catch (cause) {
        if (cause instanceof Error && cause.message.includes(injectedStorageErrorMessage)) {
          // Reserve the allowance only when a checkpoint actually consumes the injected storage fault.
          expectedErrors.push(injectedStorageErrorMessage);
          await sendProbe({ kind: 'settle', persisted: true });
          return;
        }

        throw cause;
      }
    };

    const initStart = events.length;
    send({
      type: 'init',
      canvas: {} as OffscreenCanvas,
      size: { width: 640, height: 480 },
      dpr: 1,
      debugBridge: true
    });
    await waitForEvent(initStart, (event): event is Extract<PaintEvent, { type: 'ready' }> => event.type === 'ready');
    for (const resource of sampledAbrPreset.resources) {
      const putId = `res-${++requestCounter}`;
      const putStart = events.length;
      send({ type: 'brush-resources', requestId: putId, action: 'put', resource });
      await waitForEvent(
        putStart,
        (event): event is Extract<PaintEvent, { type: 'brush-resources' }> =>
          event.type === 'brush-resources' && event.requestId === putId
      );
    }

    await settle();

    const currentDoc = () => latestState!.document;

    const listOperators = (): GremlinOperatorDescriptor[] => {
      const doc = currentDoc();
      const active = doc.nodes.find((node) => node.id === doc.activeId);
      const rasterCount = doc.nodes.filter((node) => node.kind !== 'group').length;
      const siblings = doc.nodes.filter((node) => node.parentId === active?.parentId);
      const siblingIndex = siblings.findIndex((node) => node.id === doc.activeId);
      const below = siblingIndex > 0 ? siblings[siblingIndex - 1] : undefined;
      const canDelete = Boolean(
        active && (active.kind === 'group' ? doc.nodes.some((n) => n.kind !== 'group' && n.parentId !== active.id) : rasterCount > 1)
      );
      const canMergeDown = Boolean(
        active &&
          active.kind !== 'group' &&
          active.visible &&
          below &&
          below.kind !== 'group' &&
          below.visible
      );

      return [
        { id: 'tool.choose', enabled: true, gremlin: { weight: 3, samples: [{ tool: 'brush' }, { tool: 'eraser' }, { tool: 'lasso' }] } },
        { id: 'tool.toggle', enabled: true, gremlin: { weight: 2, samples: [{ tool: 'eraser' }, { tool: 'lasso' }] } },
        { id: 'layer.add', enabled: true, gremlin: { weight: 4, adds: 'layer' } },
        { id: 'layer.addGroup', enabled: true, gremlin: { weight: 2, adds: 'group' } },
        { id: 'layer.duplicate', enabled: true, gremlin: { weight: 2, adds: 'layer' } },
        { id: 'layer.delete', enabled: canDelete, gremlin: { weight: 3 } },
        { id: 'layer.mergeDown', enabled: canMergeDown, gremlin: { weight: 3 } },
        { id: 'layer.moveUp', enabled: siblingIndex >= 0 && siblingIndex < siblings.length - 1, gremlin: { weight: 2 } },
        { id: 'layer.moveDown', enabled: siblingIndex > 0, gremlin: { weight: 2 } },
        { id: 'layer.toggleAlphaLock', enabled: active?.kind !== 'group', gremlin: { weight: 2 } },
        { id: 'layer.toggleClip', enabled: active?.kind !== 'group' && siblingIndex > 0, gremlin: { weight: 2 } },
        { id: 'layer.select', enabled: doc.nodes.length > 0, gremlin: { weight: 3, targetLayer: true } },
        { id: 'layer.setVisibility', enabled: true, gremlin: { weight: 3, samples: [{ visible: true }, { visible: false }] } },
        { id: 'layer.setOpacity', enabled: true, gremlin: { weight: 3, samples: [{ opacity: 0 }, { opacity: 0.5 }, { opacity: 1 }] } },
        { id: 'layer.setBlend', enabled: true, gremlin: { weight: 3, samples: [{ blend: 'normal' }, { blend: 'multiply' }] } },
        { id: 'layer.addMask', enabled: Boolean(active && !active.mask), gremlin: { weight: 3, mask: 'missing' } },
        { id: 'layer.deleteMask', enabled: Boolean(active?.mask), gremlin: { weight: 2, mask: 'present' } },
        { id: 'layer.applyMask', enabled: Boolean(active && active.kind !== 'group' && active.mask), gremlin: { weight: 2, mask: 'raster' } },
        { id: 'layer.setMaskOverlay', enabled: true, gremlin: { weight: 1, mask: 'present', samples: [{ enabled: true }, { enabled: false }] } },
        { id: 'layer.setMaskPaint', enabled: true, gremlin: { weight: 2, mask: 'present', samples: [{ paint: 'hide' }, { paint: 'reveal' }] } },
        { id: 'layer.toggleLinearBlending', enabled: true, gremlin: { weight: 1 } },
        { id: 'history.undo', enabled: true, gremlin: { weight: 4, history: 'undo' } },
        { id: 'history.redo', enabled: true, gremlin: { weight: 3, history: 'redo' } },
        { id: 'brush.setSize', enabled: true, gremlin: { weight: 2, samples: [{ size: 4 }, { size: 28 }, { size: 96 }] } },
        { id: 'brush.scaleSize', enabled: true, gremlin: { weight: 1, samples: [{ factor: 0.8 }, { factor: 1.25 }] } },
        { id: 'brush.setOpacity', enabled: true, gremlin: { weight: 2, samples: [{ opacity: 0 }, { opacity: 0.5 }, { opacity: 1 }] } },
        { id: 'color.set', enabled: true, gremlin: { weight: 2, samples: [{ color: '#e8590c' }, { color: '#1971c2' }] } },
        { id: 'color.swap', enabled: true, gremlin: { weight: 1 } },
        { id: 'color.reset', enabled: true, gremlin: { weight: 1 } },
        { id: 'camera.zoomBy', enabled: true, gremlin: { weight: 1, samples: [{ factor: 0.8 }, { factor: 1.25 }] } },
        { id: 'camera.resetZoom', enabled: true, gremlin: { weight: 1 } },
        { id: 'camera.toggleMirror', enabled: true, gremlin: { weight: 1 } },
        { id: 'camera.reset', enabled: true, gremlin: { weight: 1 } },
        { id: 'symmetry.toggle', enabled: true, gremlin: { weight: 1 } },
        { id: 'symmetry.setMode', enabled: true, gremlin: { weight: 1, samples: [{ mode: 'vertical' }, { mode: 'off' }] } }
      ];
    };

    const state = (): GremlinTargetState => {
      const doc = currentDoc();
      return {
        layers: doc.nodes.map((node) => ({
          id: node.id,
          kind: node.kind === 'group' ? 'group' : 'raster',
          visible: node.visible,
          hasMask: Boolean(node.mask)
        })),
        activeId: doc.activeId,
        activeTarget: doc.activeTarget.type === 'mask' ? 'mask' : 'layer',
        activePaintable: doc.activePaintable,
        tool,
        canUndo: doc.canUndo,
        canRedo: doc.canRedo
      };
    };

    const dispatch = async (
      id: string,
      params?: unknown,
      meta?: { readonly layerIndex?: number }
    ): Promise<GremlinDispatchOutcome> =>
      runScoped(async () => {
        const doc = currentDoc();
        const active = doc.nodes.find((node) => node.id === doc.activeId);
        const arg = (params ?? {}) as Record<string, unknown>;

        switch (id) {
          case 'tool.choose':
            tool = (arg.tool as typeof tool) ?? 'brush';
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'tool.toggle':
            tool = tool === arg.tool ? 'brush' : ((arg.tool as typeof tool) ?? 'eraser');
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'layer.add':
            send({ type: 'layer', action: { type: 'add' } });
            break;
          case 'layer.addGroup':
            send({ type: 'layer', action: { type: 'add-group' } });
            break;
          case 'layer.duplicate':
            send({ type: 'layer', action: { type: 'duplicate', id: doc.activeId } });
            break;
          case 'layer.delete':
            send({ type: 'layer', action: { type: 'delete', id: doc.activeId } });
            break;
          case 'layer.mergeDown':
            send({ type: 'layer', action: { type: 'merge-down', id: doc.activeId } });
            break;
          case 'layer.moveUp':
            send({ type: 'layer', action: { type: 'move', id: doc.activeId, direction: 1 } });
            break;
          case 'layer.moveDown':
            send({ type: 'layer', action: { type: 'move', id: doc.activeId, direction: -1 } });
            break;
          case 'layer.toggleAlphaLock':
            if (active?.kind === 'group') {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            send({
              type: 'layer',
              action: { type: 'update', id: doc.activeId, patch: { alphaLock: !active?.alphaLock } }
            });
            break;
          case 'layer.toggleClip':
            if (active?.kind === 'group') {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            send({
              type: 'layer',
              action: { type: 'update', id: doc.activeId, patch: { clipping: !active?.clipping } }
            });
            break;
          case 'layer.select': {
            const targetIndex = meta?.layerIndex ?? 0;
            const chosen = doc.nodes[targetIndex % doc.nodes.length];
            if (!chosen) {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            const requestedTarget = arg.target === 'mask' && chosen.mask ? 'mask' : 'pixels';
            send({ type: 'layer', action: { type: 'select', id: chosen.id, target: requestedTarget } });
            break;
          }
          case 'layer.setVisibility':
            send({ type: 'layer', action: { type: 'update', id: doc.activeId, patch: { visible: Boolean(arg.visible) } } });
            break;
          case 'layer.setOpacity':
            send({ type: 'layer', action: { type: 'update', id: doc.activeId, patch: { opacity: Number(arg.opacity) } } });
            break;
          case 'layer.setBlend': {
            const requestedBlend = String(arg.blend) as GroupBlendMode;
            if (active?.kind !== 'group' && requestedBlend === 'pass-through') {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            send({
              type: 'layer',
              action: { type: 'update', id: doc.activeId, patch: { blend: requestedBlend as BlendMode } }
            });
            break;
          }
          case 'layer.addMask':
            if (active?.mask) {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            send({ type: 'layer', action: { type: 'add-mask', id: doc.activeId } });
            break;
          case 'layer.deleteMask':
            if (!active?.mask) {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            send({ type: 'layer', action: { type: 'delete-mask', id: doc.activeId } });
            break;
          case 'layer.applyMask':
            if (!active?.mask || active.kind === 'group') {
              return { status: 'refused', code: 'disabled', reason: 'Test target unavailable.', requestId: crypto.randomUUID() };
            }

            send({ type: 'layer', action: { type: 'apply-mask', id: doc.activeId } });
            break;
          case 'layer.setMaskOverlay':
            send({ type: 'mask-overlay', enabled: Boolean(arg.enabled) });
            break;
          case 'layer.setMaskPaint':
            send({ type: 'mask-paint', paint: arg.paint === 'hide' ? 'hide' : 'reveal' });
            break;
          case 'layer.toggleLinearBlending':
            send({ type: 'blending', linear: !doc.linearBlending });
            break;
          case 'history.undo':
            send({ type: 'undo' });
            break;
          case 'history.redo':
            send({ type: 'redo' });
            break;
          case 'brush.setSize':
            brush = { ...brush, size: Math.max(1, Number(arg.size)) };
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'brush.scaleSize':
            brush = { ...brush, size: Math.max(1, Math.min(256, brush.size * Number(arg.factor))) };
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'brush.setOpacity':
            brush = { ...brush, opacity: Math.max(0, Math.min(1, Number(arg.opacity))) };
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'color.set':
            brush = { ...brush, color: String(arg.color) };
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'color.swap':
          case 'color.reset':
            brush = { ...brush, color: '#344b66' };
            return { status: 'committed', requestId: crypto.randomUUID() };
          case 'camera.zoomBy':
            camera = { ...camera, zoom: Math.max(0.25, Math.min(8, camera.zoom * Number(arg.factor))) };
            send({ type: 'view', camera, size: { width: 640, height: 480 }, dpr: 1 });
            break;
          case 'camera.resetZoom':
            camera = { ...camera, zoom: 1 };
            send({ type: 'view', camera, size: { width: 640, height: 480 }, dpr: 1 });
            break;
          case 'camera.toggleMirror':
            camera = { ...camera, mirrored: !camera.mirrored };
            send({ type: 'view', camera, size: { width: 640, height: 480 }, dpr: 1 });
            break;
          case 'camera.reset':
            camera = defaultCamera();
            send({ type: 'view', camera, size: { width: 640, height: 480 }, dpr: 1 });
            break;
          case 'symmetry.toggle':
            symmetryMode = symmetryMode === 'off' ? 'vertical' : 'off';
            send({
              type: 'feature',
              feature: 'symmetry',
              command: { ...defaultPaintSymmetry(), mode: symmetryMode, x: 320, y: 240 }
            });
            break;
          case 'symmetry.setMode':
            symmetryMode = (arg.mode as typeof symmetryMode) ?? 'off';
            send({
              type: 'feature',
              feature: 'symmetry',
              command: { ...defaultPaintSymmetry(), mode: symmetryMode, x: 320, y: 240 }
            });
            break;
          default:
            return { status: 'refused', code: 'unknown-operator', requestId: crypto.randomUUID(), reason: `Unknown headless operator "${id}".` };
        }

        await settle();
        return { status: 'committed', requestId: crypto.randomUUID() };
      });

    const stroke = async (action: GremlinStrokeAction) =>
      runScoped(async () => {
        const doc = currentDoc();
        if (!doc.activePaintable || action.points.length === 0) {
          return { applied: false, skippedReason: 'Active target is not paintable.' };
        }

        if (doc.activeTarget.type === 'mask' && action.engine.id !== 'round') {
          return { applied: false, skippedReason: 'Mask painting requires the round engine.' };
        }

        const baseBrush: Brush = {
          ...brush,
          tool: action.tool ?? 'brush'
        };
        const strokeBrushConfig: Brush = {
          ...baseBrush,
          engine:
            action.engine.id === 'ribbon'
              ? { id: 'ribbon', settings: action.engine.settings }
              : action.engine.id === 'abr'
                ? {
                    id: 'abr',
                    settings: {
                      ...sampledAbrPreset.engine.settings,
                      blendMode: baseBrush.tool === 'eraser' ? 'Cler' : 'Nrml'
                    }
                  }
                : action.engine.id === 'round'
                  ? { id: 'round', settings: {} }
                  : { id: action.engine.id, settings: action.engine.settings }
        };
        const eventStart = events.length;
        const [first, ...rest] = action.points;
        send({
          type: 'begin',
          brush: strokeBrushConfig,
          samples: [{ x: first!.x, y: first!.y, pressure: first!.pressure, time: first!.time }]
        });

        if (rest.length > 0) {
          send({
            type: 'samples',
            samples: rest.map((point) => ({ x: point.x, y: point.y, pressure: point.pressure, time: point.time }))
          });
        }

        send({ type: 'end' });
        await settle();

        const strokeReceipts = events
          .slice(eventStart)
          .flatMap((entry) => (entry.type === 'receipt' && entry.receipt.kind === 'stroke' ? [entry.receipt] : []));
        const receipt = strokeReceipts.at(-1);
        if (!receipt) {
          return { applied: false, skippedReason: 'No stroke receipt was emitted at settlement.' };
        }

        if (receipt.status !== 'committed') {
          return {
            applied: false,
            skippedReason: `Stroke receipt status was "${receipt.status}"${receipt.reason ? ` (${receipt.reason})` : ''}.`
          };
        }

        const resolved = receipt.stroke;
        if (!resolved) {
          return { applied: false, skippedReason: 'Committed stroke receipt did not report resolved engine/solver metadata.' };
        }

        const actualEngine =
          resolved.engineId === 'eraser' && action.tool === 'eraser' && resolved.solverId === 'round'
            ? 'round'
            : resolved.engineId;
        const sampledAbr =
          resolved.solverId === 'abr' &&
          typeof resolved.resourceId === 'string' &&
          resolved.resourceId === sampledAbrResourceId;

        if (action.engine.id === 'abr' && !sampledAbr) {
          return {
            applied: false,
            skippedReason: `ABR stroke did not resolve sampled tip resource "${String(sampledAbrResourceId)}" (got "${String(resolved.resourceId)}").`
          };
        }

        return {
          applied: true,
          actualEngine,
          solverId: resolved.solverId,
          resourceId: resolved.resourceId,
          sampledAbr,
          settingsApplied: true
        };
      });

    const fault = async (kind: 'storage-error') => {
      await runScoped(() => sendProbe({ kind: 'inject-fault', fault: kind }));
    };

    const documentHash = async () => (await runScoped(() => sendProbe({ kind: 'document-hash' }))).hash;

    const layerTileHashes = async (): Promise<LayerTileHashes> =>
      (await runScoped(() => sendProbe({ kind: 'layer-tile-hashes' }))).hashes;

    const exportStartDocument = async (): Promise<string> =>
      runScoped(async () => {
        await settle(true);
        const requestId = `dl-${++requestCounter}`;
        const downloadStart = events.length;
        send({ type: 'download', requestId });
        const downloaded = await waitForEvent(
          downloadStart,
          (event): event is Extract<PaintEvent, { type: 'download' }> =>
            event.type === 'download' && event.requestId === requestId
        );
        return toBase64(new Uint8Array(await downloaded.blob.arrayBuffer()));
      });

    const loadStartDocument = async (base64: string) =>
      runScoped(async () => {
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        const importId = `imp-${++requestCounter}`;
        const importStart = events.length;
        send({ type: 'import', file: new Blob([bytes]), requestId: importId });
        const imported = await waitForEvent(
          importStart,
          (event): event is Extract<PaintEvent, { type: 'imported' }> =>
            event.type === 'imported' && event.requestId === importId
        );
        if (!imported.result.ok) {
          throw new Error(imported.result.error);
        }

        await settle(true);
      });

    const saveAndReload = async () => {
      const exported = await exportStartDocument();
      await loadStartDocument(exported);
    };

    const undoAll = async () =>
      runScoped(async () => {
        let steps = 0;
        while (currentDoc().canUndo && steps < maxHistoryWalk) {
          send({ type: 'undo' });
          await settle(false);
          steps++;
        }

        await settle(true);
        return steps;
      });

    const redoAll = async (steps: number) =>
      runScoped(async () => {
        let done = 0;
        while (done < steps && currentDoc().canRedo) {
          send({ type: 'redo' });
          await settle(false);
          done++;
        }

        await settle(true);
        return done;
      });

    const errors = (): GremlinTargetErrors => {
      const remainingAllowed = [...expectedErrors];
      const unexpectedTrace = runtimeErrors.filter((event) => {
        if (event.type === 'error') {
          const matchIndex = remainingAllowed.findIndex((allowed) => event.message.includes(allowed));
          if (matchIndex >= 0) {
            remainingAllowed.splice(matchIndex, 1);
            return false;
          }
        }

        return true;
      });

      return {
        pageErrors: [...consoleCapture.pageErrors],
        consoleErrors: [...consoleCapture.consoleErrors],
        gpuErrors: [...gpuErrors],
        traceErrors: unexpectedTrace
      };
    };

    const memory = async () => {
      const hashes = await layerTileHashes();
      let tileCount = 0;
      for (const tiles of Object.values(hashes)) {
        tileCount += Object.keys(tiles).length;
      }

      // Headless uses a CPU tile-stamping double with no real GPU allocations; gpuBytes is measured on WebGPU in E2E.
      return {
        tileCount,
        tileBytes: tileCount * TILE_BYTES
      };
    };

    const target: GremlinTarget = {
      listOperators,
      state,
      dispatch,
      stroke,
      fault,
      documentHash,
      saveAndReload,
      loadStartDocument,
      undoAll,
      redoAll,
      errors,
      memory,
      diagnostics: async () => ({
        documentHash: await documentHash(),
        layerTileHashes: await layerTileHashes(),
        state: state(),
        pageErrors: [...consoleCapture.pageErrors],
        consoleErrors: [...consoleCapture.consoleErrors],
        gpuErrors: [...gpuErrors],
        errors: errors().traceErrors
      })
    };

    return {
      target,
      exportStartDocument,
      dispose
    };
  } catch (cause) {
    dispose();
    throw cause;
  }
}

type ConsoleCollector = {
  readonly id: number;
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
};

const consoleScope = new AsyncLocalStorage<ConsoleCollector>();
const activeConsoleCollectors = new Set<ConsoleCollector>();
let nextCollectorId = 0;
let consoleErrorSpy: ReturnType<typeof vi.spyOn> | undefined;
let consoleWarnSpy: ReturnType<typeof vi.spyOn> | undefined;
let unhandledRejectionListener: ((reason: unknown) => void) | undefined;

/**
 * Scoped console and unhandledRejection capture using vitest spies and `AsyncLocalStorage` so overlapping headless
 * harnesses never cross-contaminate errors, and `afterEach` / init-failure cleanup always restores spies and listeners.
 */
function attachConsoleCapture() {
  const collector: ConsoleCollector = { id: ++nextCollectorId, consoleErrors: [], pageErrors: [] };
  if (activeConsoleCollectors.size === 0) {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      const target = resolveScopedCollector();
      if (target) {
        target.consoleErrors.push(args.map(formatConsoleArg).join(' '));
      }
    });
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      const target = resolveScopedCollector();
      if (target) {
        target.consoleErrors.push(args.map(formatConsoleArg).join(' '));
      }
    });
    unhandledRejectionListener = (reason: unknown) => {
      const target = resolveScopedCollector();
      if (target) {
        target.pageErrors.push(formatConsoleArg(reason));
      }
    };
    process.on('unhandledRejection', unhandledRejectionListener);
  }

  activeConsoleCollectors.add(collector);

  return {
    collector,
    consoleErrors: collector.consoleErrors,
    pageErrors: collector.pageErrors,
    release() {
      if (!activeConsoleCollectors.delete(collector)) {
        return;
      }

      if (activeConsoleCollectors.size === 0) {
        resetConsoleCapture();
      }
    }
  };
}

function resolveScopedCollector(): ConsoleCollector | undefined {
  const scoped = consoleScope.getStore();
  if (scoped && activeConsoleCollectors.has(scoped)) {
    return scoped;
  }

  if (activeConsoleCollectors.size === 1) {
    return activeConsoleCollectors.values().next().value;
  }

  return undefined;
}

function resetConsoleCapture(): void {
  activeConsoleCollectors.clear();
  consoleErrorSpy?.mockRestore();
  consoleErrorSpy = undefined;
  consoleWarnSpy?.mockRestore();
  consoleWarnSpy = undefined;
  if (unhandledRejectionListener) {
    process.off('unhandledRejection', unhandledRejectionListener);
    unhandledRejectionListener = undefined;
  }
}

function formatConsoleArg(arg: unknown): string {
  if (arg instanceof Error) {
    return arg.stack ?? arg.message;
  }

  if (typeof arg === 'string') {
    return arg;
  }

  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

function buildSampledAbrPreset() {
  return prepareAbrBrush({
    id: 'gremlin-sampled-abr',
    name: 'Gremlin Sampled ABR',
    preset: {
      kind: 'brush',
      sourceId: 'gremlin-sampled-abr',
      tip: { kind: 'sampled', diameter: pixels(18), spacing: percent(15) }
    },
    tipImage: {
      width: 4,
      height: 4,
      depth: 8,
      sourceDepth: 8,
      data: Uint8Array.from([0, 128, 128, 0, 128, 255, 255, 128, 128, 255, 255, 128, 0, 128, 128, 0])
    },
    resources: [],
    source: { format: 'photoshop-abr/v1', bytes: new Uint8Array() }
  });
}

function parseHexColor(color: string): readonly [number, number, number] {
  const hex = color.startsWith('#') ? color.slice(1) : color;
  if (hex.length !== 6) {
    return [52, 75, 102];
  }

  return [
    Number.parseInt(hex.slice(0, 2), 16) || 0,
    Number.parseInt(hex.slice(2, 4), 16) || 0,
    Number.parseInt(hex.slice(4, 6), 16) || 0
  ];
}

const injectedStorageErrorMessage = 'Injected Paint storage write failure.';
const maxHistoryWalk = 512;
