import type { z } from 'zod';
import { documentOperations, type OperationOutcome } from '../operations/documentOperations';
import {
  buildFailureBundle,
  type GremlinBundleDiagnostics,
  type GremlinCanvasOffset,
  type GremlinFailureBundle,
  type GremlinRecordingEnvironment
} from './bundle';
import { createPrng, type SeededPrng } from './prng';
import { shrinkSequence, type ShrinkOptions, type ShrinkResult } from './shrink';
import type { PaintIntentTape } from '../intentLog/tape';

/** One pointer sample in a synthetic gremlin stroke, in canvas CSS pixels with monotonic `time` in ms. */
export type GremlinStrokePoint = {
  readonly x: number;
  readonly y: number;
  readonly pressure: number;
  readonly tiltX?: number;
  readonly tiltY?: number;
  readonly time: number;
};

/**
 * Pure-data specification of a brush engine the fuzzer may pick for synthetic strokes.
 * Adding a new solver (such as `ribbon`) requires adding only a data entry here or in `options.engines`.
 */
export type GremlinBrushEngineSpec = {
  readonly id: string;
  readonly settings?: Record<string, unknown>;
  /** Relative selection weight when choosing an engine. Defaults to `1`. */
  readonly weight?: number;
  /** Whether this engine can paint layer masks. Defaults to `id === 'round'`. */
  readonly maskCompatible?: boolean;
  /** Whether this engine supports erasing on the same engine. Defaults to `true`. */
  readonly supportsEraser?: boolean;
};

/** Serializable brush engine selection carried by a generated stroke action. */
export type GremlinBrushEngineSelection = {
  readonly id: string;
  readonly settings: Record<string, unknown>;
};

/** Default data-driven engine catalog covering round, ABR, and the Track 4A ribbon solver. */
export const defaultBrushEngines: readonly GremlinBrushEngineSpec[] = [
  { id: 'round', settings: {}, weight: 3 },
  { id: 'abr', settings: {}, weight: 2 },
  { id: 'ribbon', settings: { nibAngle: 30, nibAspect: 0.25 }, weight: 2 }
];

/** An operator dispatch action. When `layerIndex` is set, the target resolves it to the live layer ID at that index. */
export type GremlinDispatchAction = {
  readonly kind: 'dispatch';
  readonly id: string;
  readonly params?: unknown;
  /** Position-based layer reference so replayed and shrunk sequences remain independent of random layer UUIDs. */
  readonly layerIndex?: number;
};

/** A synthetic pointer stroke targeting a specific brush engine and tool slot. */
export type GremlinStrokeAction = {
  readonly kind: 'stroke';
  readonly points: readonly GremlinStrokePoint[];
  readonly engine: GremlinBrushEngineSelection;
  readonly pointerType?: 'pen' | 'mouse' | 'touch';
  readonly tool?: 'brush' | 'eraser';
};

/** A transient fault injection action (aborted checkpoint / storage write failure). */
export type GremlinFaultAction = {
  readonly kind: 'fault';
  readonly fault: 'storage-error';
};

/** One replayable action generated and executed by the gremlin fuzzer. */
export type GremlinAction = GremlinDispatchAction | GremlinStrokeAction | GremlinFaultAction;

/** Operator availability entry matching `window.__paintDebug.listOperators()`. */
export type GremlinOperatorDescriptor = {
  readonly id: string;
  readonly enabled: boolean;
  readonly params?: Record<string, unknown>;
};

/** Minimal summary of one layer used to keep generated layer/mask/transform dispatches valid. */
export type GremlinLayerSummary = {
  readonly id: string;
  readonly kind: 'raster' | 'group';
  readonly visible: boolean;
  readonly hasMask: boolean;
  /** Whether the layer currently contains committed tiles. `undefined` means unknown. */
  readonly hasPaint?: boolean;
};

/** Optional live state snapshot consulted during adaptive generation to avoid invalid preconditions. */
export type GremlinTargetState = {
  readonly layers: readonly GremlinLayerSummary[];
  readonly activeId: string;
  readonly activeTarget: 'layer' | 'mask';
  readonly activePaintable: boolean;
  readonly tool: string;
  readonly transformActive?: boolean;
  readonly hasClipboard?: boolean;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
};

/** Outcome returned by {@link GremlinTarget.dispatch}. */
export type GremlinDispatchOutcome = OperationOutcome | {
  readonly status: 'ok' | 'unknown-operator' | 'invalid-params' | 'disabled' | 'failed';
  readonly message?: string;
  readonly value?: unknown;
};

/** Optional outcome returned by {@link GremlinTarget.stroke}. */
export type GremlinStrokeOutcome = {
  /** `false` when the stroke could not be applied; treated as a `stroke-error` violation. */
  readonly applied?: boolean;
  readonly skippedReason?: string;
  /** Authoritative brush engine ID resolved by the runtime; mismatches against `action.engine.id` fail the run. */
  readonly actualEngine?: string;
  /** Authoritative raster solver ID resolved by the runtime (e.g. `'round'`, `'abr'`, `'ribbon'`). */
  readonly solverId?: string;
  /** Authoritative sampled tip resource ID resolved by the runtime for ABR strokes. */
  readonly resourceId?: string;
  /** Actual brush preset ID observed on the executed stroke, when applicable. */
  readonly presetId?: string;
  /** Whether an `'abr'` stroke executed with a genuine sampled tip texture (not an analytic round tip). */
  readonly sampledAbr?: boolean;
  /** Whether requested engine settings (such as ribbon nib angle/aspect) were applied, or `false` if unavailable. */
  readonly settingsApplied?: boolean;
};

/** Per-engine and per-resolved-solver stroke counts observed during a gremlin run. */
export type GremlinStrokeStats = {
  readonly total: number;
  readonly byEngine: Readonly<Record<string, number>>;
  /** Counts keyed by the authoritative runtime `solverId` reported on each stroke. */
  readonly bySolver: Readonly<Record<string, number>>;
  readonly sampledAbrStrokes: number;
  readonly unappliedSettingsStrokes: number;
};

/** Error channels collected from a target for invariant verification. */
export type GremlinTargetErrors = {
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly gpuErrors: readonly unknown[];
  readonly traceErrors: readonly unknown[];
  readonly untrackedReads?: readonly string[];
};

/** Tile and GPU memory usage snapshot for budget verification. */
export type GremlinMemorySnapshot = {
  readonly tileCount: number;
  readonly tileBytes: number;
  readonly gpuBytes?: number;
};

/** Memory ceilings enforced by {@link checkGremlinInvariants}. */
export type GremlinBudget = {
  readonly maxTiles?: number;
  readonly maxTileBytes?: number;
  readonly maxGpuBytes?: number;
};

/** Classification of an invariant failure detected by the gremlin runner. */
export type GremlinViolationKind =
  | 'undo-redo-mismatch'
  | 'save-reload-mismatch'
  | 'page-error'
  | 'console-error'
  | 'strict-read-untracked'
  | 'gpu-error'
  | 'trace-error'
  | 'memory-budget'
  | 'dispatch-error'
  | 'stroke-error'
  | 'custom';

/** One invariant violation recorded during a gremlin run. */
export type GremlinViolation = {
  readonly kind: GremlinViolationKind;
  readonly message: string;
  readonly details?: Record<string, unknown>;
};

/**
 * Environment-agnostic execution surface driven by the gremlin fuzzer.
 * Implemented by headless paint-core tests and by real-browser Playwright harnesses over `window.__paintDebug`.
 */
export type GremlinTarget = {
  /** Lists registered operators and their current `enabled` flags. */
  listOperators(): readonly GremlinOperatorDescriptor[] | Promise<readonly GremlinOperatorDescriptor[]>;
  /** Optional snapshot of current layer/tool state for precondition-aware generation. */
  state?(): GremlinTargetState | Promise<GremlinTargetState>;
  /** Dispatches an operator by ID; resolves `meta.layerIndex` to a live layer ID when supplied. */
  dispatch(
    id: string,
    params?: unknown,
    meta?: { readonly layerIndex?: number }
  ): GremlinDispatchOutcome | Promise<GremlinDispatchOutcome>;
  /** Executes a synthetic pointer stroke using the requested brush engine and tool. */
  stroke(action: GremlinStrokeAction): void | GremlinStrokeOutcome | Promise<void | GremlinStrokeOutcome>;
  /** Injects a transient fault (such as a one-shot checkpoint failure) and verifies recovery. */
  fault?(fault: GremlinFaultAction['fault']): void | Promise<void>;
  /** Returns the canonical content hash of the committed document. */
  documentHash(): string | Promise<string>;
  /** Persists the current document and reloads it from durable storage (e.g. `page.reload()` in the browser). */
  saveAndReload(): void | Promise<void>;
  /** Optional `.paint` archive export/import round-trip verified alongside storage reload. */
  exportAndImport?(): void | Promise<void>;
  /** Optional hook restoring a base64 `.paint` starting document before replaying a bundle. */
  loadStartDocument?(base64: string): void | Promise<void>;
  /** Undoes until history can no longer undo and returns the number of undo steps performed. */
  undoAll(): number | Promise<number>;
  /** Redoes `steps` times and returns the number of redo steps performed. */
  redoAll(steps: number): number | Promise<number>;
  /** Reads all captured page, console, GPU, and runtime trace errors. */
  errors(): GremlinTargetErrors | Promise<GremlinTargetErrors>;
  /** Reads current tile and optional GPU memory usage. */
  memory(): GremlinMemorySnapshot | Promise<GremlinMemorySnapshot>;
  /** Optional Phase 0 diagnostic payload attached when exporting a failure bundle. */
  diagnostics?(): GremlinBundleDiagnostics | Promise<GremlinBundleDiagnostics>;
  /** Captures the actual engine input before invariants reload the session. */
  captureIntents?(seed?: number): Promise<PaintIntentTape>;
};

/** Options controlling action generation in {@link generateGremlinAction} and {@link generateGremlinSequence}. */
export type GremlinGeneratorOptions = {
  /** Data-driven list of brush engines available for strokes. Defaults to {@link defaultBrushEngines}. */
  readonly engines?: readonly GremlinBrushEngineSpec[];
  /** Canvas dimensions in CSS pixels used to bound generated stroke coordinates. Defaults to `640×480`. */
  readonly canvas?: { readonly width: number; readonly height: number };
  /** Whether to emit `{ kind: 'fault', fault: 'storage-error' }` actions. Defaults to `false`. */
  readonly includeFaults?: boolean;
  /** Probability of emitting a fault action on each step when `includeFaults` is true. Defaults to `0.04`. */
  readonly faultProbability?: number;
  /** Probability of emitting a synthetic stroke when no modal transform is active. Defaults to `0.35`. */
  readonly strokeProbability?: number;
  /** Upper bound on layers before skipping `layer.add` / `layer.duplicate`. Defaults to `8`. */
  readonly maxLayers?: number;
  /** Upper bound on groups before skipping `layer.addGroup`. Defaults to `3`. */
  readonly maxGroups?: number;
  /** Optional live state used to respect layer/mask/transform preconditions. */
  readonly state?: GremlinTargetState;
};

/** Parameters for offline sequence generation with {@link generateGremlinSequence}. */
export type GenerateSequenceOptions = GremlinGeneratorOptions & {
  /** PRNG seed; identical seeds and inputs produce identical sequences. */
  readonly seed: number;
  /** Number of actions to generate. */
  readonly length: number;
  /** Available operators with live `enabled` flags, as returned by `listOperators()`. */
  readonly operators: readonly GremlinOperatorDescriptor[];
};

/** Options controlling invariant verification in {@link checkGremlinInvariants}. */
export type InvariantCheckOptions = {
  /** Tile and GPU memory limits. */
  readonly budget?: GremlinBudget;
  /** Verify `undoAll -> redoAll` preserves `documentHash`. Defaults to `true`. */
  readonly checkUndoRedo?: boolean;
  /** When `true` and `checkUndoRedo !== false`, fails if `undoAll()` performs 0 steps. Defaults to `false`. */
  readonly requireNonZeroUndo?: boolean;
  /** Verify `saveAndReload` preserves `documentHash`. Defaults to `true`. */
  readonly checkSaveReload?: boolean;
  /** Verify `exportAndImport` (when provided by the target) preserves `documentHash`. Defaults to `true`. */
  readonly checkExportImport?: boolean;
};

/** Result returned by {@link checkGremlinInvariants}. */
export type GremlinInvariantReport = {
  readonly ok: boolean;
  readonly violations: readonly GremlinViolation[];
  readonly documentHash: string;
  readonly undoSteps: number;
  readonly redoSteps: number;
  readonly memory: GremlinMemorySnapshot;
};

/** Options for {@link runGremlinSequence} and {@link replayGremlinBundle}. */
export type RunGremlinOptions = InvariantCheckOptions & {
  /** Optional custom predicate evaluated after executing the sequence; return a message string to flag a failure. */
  readonly customCheck?: (
    target: GremlinTarget,
    actions: readonly GremlinAction[]
  ) => string | undefined | Promise<string | undefined>;
  /** Stops running further actions as soon as a dispatch or stroke error occurs. Defaults to `true`. */
  readonly stopOnError?: boolean;
};

/** Options for adaptive live fuzzing with {@link runGremlinSession}. */
export type GremlinSessionOptions = Omit<GremlinGeneratorOptions, 'state'> &
  RunGremlinOptions & {
    /** PRNG seed controlling the entire session. */
    readonly seed: number;
    /** Number of actions to generate and execute. */
    readonly steps: number;
  };

/** Outcome of running a generated or replayed gremlin sequence against a target. */
export type GremlinRunResult = {
  readonly ok: boolean;
  readonly seed?: number;
  readonly actions: readonly GremlinAction[];
  readonly violations: readonly GremlinViolation[];
  readonly documentHash: string;
  readonly undoSteps: number;
  readonly redoSteps: number;
  readonly memory: GremlinMemorySnapshot;
  readonly strokeStats: GremlinStrokeStats;
  readonly tape?: PaintIntentTape;
};

/** Options for {@link shrinkGremlinFailure}. */
export type ShrinkGremlinFailureOptions = {
  readonly seed: number;
  readonly actions: readonly GremlinAction[];
  /** Creates a fresh, isolated target for each replay evaluation (and final diagnostic capture). */
  readonly createTarget: () => GremlinTarget | Promise<GremlinTarget>;
  /**
   * Optional custom async failure predicate. When omitted, runs {@link runGremlinSequence} on a fresh target and
   * shrinks while preserving a narrow violation fingerprint seen on the original failing sequence.
   */
  readonly fails?: (candidate: readonly GremlinAction[], target: GremlinTarget) => boolean | Promise<boolean>;
  /**
   * Optional narrow matcher deciding whether a candidate violation reproduces the original failure.
   * Defaults to exact {@link violationFingerprint} equality (`kind` + normalized message/fingerprint).
   */
  readonly matchViolation?: (
    candidate: GremlinViolation,
    original: readonly GremlinViolation[]
  ) => boolean;
  /**
   * When `true`, shrunk candidates must keep at least one committed history step (`undoSteps >= 1`).
   * Defaults to `true` automatically when the original failure had `undoSteps > 0` and involved history or persistence
   * (`undo-redo-mismatch` or `save-reload-mismatch`).
   */
  readonly requireHistoryStep?: boolean;
  readonly runOptions?: RunGremlinOptions;
  readonly shrinkOptions?: ShrinkOptions;
  /** Base64-encoded starting `.paint` document embedded into the emitted bundle. */
  readonly startDocument?: string;
  /** Canvas origin in viewport CSS pixels for genuine Phase 0 `InputRecording` coordinates. */
  readonly canvasOffset?: GremlinCanvasOffset;
  /** Target description matching `describeTarget(canvas)` for the embedded `InputRecording`. */
  readonly canvasTarget?: string;
  readonly id?: string;
  readonly note?: string;
  readonly environment?: Partial<GremlinRecordingEnvironment>;
  readonly initial?: Record<string, unknown>;
  readonly files?: GremlinFailureBundle['recording']['files'];
};

/** Result of shrinking a failing session and assembling its Phase 0-compatible failure bundle. */
export type ShrunkGremlinFailure = {
  readonly shrink: ShrinkResult<GremlinAction>;
  readonly bundle: GremlinFailureBundle;
};

/**
 * Deterministically generates a sequence of `length` valid and edge-case gremlin actions from `seed` and `operators`.
 * Only dispatches operators present in `operators` with `enabled: true` and valid generated parameters.
 */
export function generateGremlinSequence(options: GenerateSequenceOptions): GremlinAction[] {
  const rng = createPrng(options.seed);
  const actions: GremlinAction[] = [];

  for (let index = 0; index < options.length; index++) {
    actions.push(generateGremlinAction(rng, options.operators, options));
  }

  return actions;
}

/**
 * Generates a single action from `rng` using the currently enabled `operators`, configured `engines`, and optional
 * live `state`.
 */
export function generateGremlinAction(
  rng: SeededPrng,
  operators: readonly GremlinOperatorDescriptor[],
  options: GremlinGeneratorOptions = {}
): GremlinAction {
  const engines = options.engines && options.engines.length > 0 ? options.engines : defaultBrushEngines;
  const canvas = options.canvas ?? defaultCanvasSize;
  const state = options.state;
  const enabledById = new Map(operators.filter((operator) => operator.enabled).map((operator) => [operator.id, operator]));

  // When a transform session is open, prioritize closing it so subsequent edits are not blocked.
  if (state?.transformActive) {
    const closeIds = ['transform.confirm', 'transform.cancel'].filter((id) => enabledById.has(id));
    if (closeIds.length > 0 && rng.bool(0.85)) {
      return { kind: 'dispatch', id: rng.pick(closeIds) };
    }
  }

  const faultProbability = options.includeFaults ? (options.faultProbability ?? defaultFaultProbability) : 0;
  if (faultProbability > 0 && rng.bool(faultProbability)) {
    return { kind: 'fault', fault: 'storage-error' };
  }

  const candidates = buildDispatchCandidates(enabledById, state, options);
  const canStroke = !state || (!state.transformActive && state.activePaintable);
  const strokeProbability = options.strokeProbability ?? defaultStrokeProbability;

  if ((canStroke && rng.bool(strokeProbability)) || candidates.length === 0) {
    return generateStrokeAction(rng, engines, canvas, state?.activeTarget);
  }

  const chosen = rng.weighted(candidates);
  return chosen.build(rng, state);
}

/**
 * Executes a live seeded gremlin session: before each step it reads `target.listOperators()` (and `target.state()` when
 * available) to generate only valid enabled dispatches, records the exact action sequence, and checks all invariants.
 */
export async function runGremlinSession(
  target: GremlinTarget,
  options: GremlinSessionOptions
): Promise<GremlinRunResult> {
  const rng = createPrng(options.seed);
  const actions: GremlinAction[] = [];
  const executionViolations: GremlinViolation[] = [];
  const strokeTracker = createStrokeStatsTracker();
  const stopOnError = options.stopOnError ?? true;

  for (let step = 0; step < options.steps; step++) {
    const operators = await target.listOperators();
    const state = target.state ? await target.state() : undefined;
    const action = generateGremlinAction(rng, operators, { ...options, state });
    actions.push(action);

    const violation = await executeAction(target, action, step, strokeTracker);
    if (violation) {
      executionViolations.push(violation);
      if (stopOnError) {
        break;
      }
    }
  }

  return finishRun(target, actions, executionViolations, strokeTracker.snapshot(), options, options.seed >>> 0);
}

/**
 * Replays a concrete `actions` sequence against `target` and verifies all configured invariants.
 */
export async function runGremlinSequence(
  target: GremlinTarget,
  actions: readonly GremlinAction[],
  options: RunGremlinOptions = {}
): Promise<GremlinRunResult> {
  const executionViolations: GremlinViolation[] = [];
  const strokeTracker = createStrokeStatsTracker();
  const stopOnError = options.stopOnError ?? true;

  for (let step = 0; step < actions.length; step++) {
    const violation = await executeAction(target, actions[step]!, step, strokeTracker);
    if (violation) {
      executionViolations.push(violation);
      if (stopOnError) {
        break;
      }
    }
  }

  return finishRun(target, actions, executionViolations, strokeTracker.snapshot(), options);
}

/**
 * Replays a {@link GremlinFailureBundle}'s versioned `actions.sequence` against `target`.
 * Restores `bundle.startDocument` via `target.loadStartDocument` first when both are present.
 */
export async function replayGremlinBundle(
  target: GremlinTarget,
  bundle: GremlinFailureBundle,
  options: RunGremlinOptions = {}
): Promise<GremlinRunResult> {
  if (bundle.startDocument !== undefined && target.loadStartDocument) {
    await target.loadStartDocument(bundle.startDocument);
  }

  const result = await runGremlinSequence(target, bundle.actions.sequence, options);
  return { ...result, seed: bundle.actions.seed };
}

/**
 * Verifies all gremlin invariants on `target`:
 * 1. Zero page, console, `STRICT_READ_UNTRACKED`, WebGPU uncaptured, and runtime trace errors.
 * 2. Tile and GPU memory within `options.budget` (missing `gpuBytes` fails when `budget.maxGpuBytes` is set).
 * 3. `undoAll() -> redoAll(undone)` reproduces the exact pre-undo `documentHash` (and requires `undoSteps > 0` when
 *    `requireNonZeroUndo` is true).
 * 4. `saveAndReload()` (and optional `exportAndImport()`) reproduces the exact pre-reload `documentHash`.
 * 5. Re-checks errors and memory after history replay and reload.
 */
export async function checkGremlinInvariants(
  target: GremlinTarget,
  options: InvariantCheckOptions = {}
): Promise<GremlinInvariantReport> {
  const violations: GremlinViolation[] = [];
  const seenErrorKeys = new Set<string>();
  const collectErrors = async (stage: string) => {
    const captured = await target.errors();
    appendErrorViolations(violations, seenErrorKeys, captured, stage);
  };
  const checkMemory = async (stage: string) => {
    const snapshot = await target.memory();
    appendMemoryViolations(violations, snapshot, options.budget, stage);
    return snapshot;
  };

  await collectErrors('post-sequence');
  let memory = await checkMemory('post-sequence');
  let hash = await target.documentHash();
  let undoSteps = 0;
  let redoSteps = 0;

  if (options.checkUndoRedo !== false) {
    const beforeUndoHash = hash;
    undoSteps = await target.undoAll();
    redoSteps = await target.redoAll(undoSteps);
    const afterRedoHash = await target.documentHash();

    if (options.requireNonZeroUndo && undoSteps === 0) {
      violations.push({
        kind: 'undo-redo-mismatch',
        message: 'Undo/redo round-trip performed 0 undo steps; expected committed edits.',
        details: { undoSteps, redoSteps, beforeUndoHash, afterRedoHash }
      });
    } else if (redoSteps !== undoSteps || afterRedoHash !== beforeUndoHash) {
      violations.push({
        kind: 'undo-redo-mismatch',
        message: `Undo/redo round-trip diverged (undid ${undoSteps}, redid ${redoSteps}, before=${beforeUndoHash}, after=${afterRedoHash}).`,
        details: { undoSteps, redoSteps, beforeUndoHash, afterRedoHash }
      });
    }

    hash = afterRedoHash;
  }

  if (options.checkSaveReload !== false) {
    const beforeReloadHash = hash;
    await target.saveAndReload();
    const afterReloadHash = await target.documentHash();

    if (afterReloadHash !== beforeReloadHash) {
      violations.push({
        kind: 'save-reload-mismatch',
        message: `Storage save/reload round-trip diverged (before=${beforeReloadHash}, after=${afterReloadHash}).`,
        details: { mode: 'storage', beforeReloadHash, afterReloadHash }
      });
    }

    hash = afterReloadHash;
  }

  if (options.checkExportImport !== false && target.exportAndImport) {
    const beforeExportHash = hash;
    await target.exportAndImport();
    const afterExportHash = await target.documentHash();

    if (afterExportHash !== beforeExportHash) {
      violations.push({
        kind: 'save-reload-mismatch',
        message: `.paint export/import round-trip diverged (before=${beforeExportHash}, after=${afterExportHash}).`,
        details: { mode: 'export-import', beforeExportHash, afterExportHash }
      });
    }

    hash = afterExportHash;
  }

  await collectErrors('post-invariants');
  memory = await checkMemory('post-invariants');

  return {
    ok: violations.length === 0,
    violations,
    documentHash: hash,
    undoSteps,
    redoSteps,
    memory
  };
}

/**
 * Produces a narrow, step- and hash-invariant fingerprint (`kind:normalized-message`) for matching the same root
 * failure across delta-debugging shrink candidates. Callers may supply `violation.details.fingerprint` to override.
 */
export function violationFingerprint(violation: GremlinViolation): string {
  if (typeof violation.details?.fingerprint === 'string' && violation.details.fingerprint.length > 0) {
    return `${violation.kind}:${violation.details.fingerprint}`;
  }

  const normalized = violation.message
    .replace(/^Step \d+:\s*/, '')
    .replace(/\b(before|after)=[0-9a-f]{16}\b/g, '$1=<hash>')
    .replace(/\bundid \d+, redid \d+/g, 'undid <n>, redid <n>')
    .replace(/\b\d+ bytes\b/g, '<n> bytes')
    .replace(/\bTile count \d+\b/g, 'Tile count <n>');
  return `${violation.kind}:${normalized}`;
}

/**
 * Shrinks a failing gremlin action sequence with delta debugging and exports a replayable Phase 0-compatible
 * {@link GremlinFailureBundle}. Matches the original failure narrowly by {@link violationFingerprint} (not broad
 * `kind`-only matching) and preserves at least one history step whenever the original failure involves history.
 */
export async function shrinkGremlinFailure(options: ShrinkGremlinFailureOptions): Promise<ShrunkGremlinFailure> {
  let latestViolations: readonly GremlinViolation[] = [];
  let latestDiagnostics: GremlinBundleDiagnostics = {};
  let latestTape: PaintIntentTape | undefined;
  let originalViolations: readonly GremlinViolation[] | undefined;
  let targetFingerprints: Set<string> | undefined;
  let needsHistoryStep = options.requireHistoryStep;

  const shrink = await shrinkSequence(
    options.actions,
    async (candidate) => {
      const target = await options.createTarget();
      if (options.fails) {
        const failed = await options.fails(candidate, target);
        if (failed) {
          latestViolations = [
            {
              kind: 'custom',
              message: `Custom failure predicate matched on ${candidate.length}-action sequence.`
            }
          ];
          latestDiagnostics = await readTargetDiagnostics(target);
        }

        return failed;
      }

      const result = await runGremlinSequence(target, candidate, options.runOptions);
      if (!result.ok) {
        if (!originalViolations) {
          originalViolations = result.violations;
          targetFingerprints = new Set(result.violations.map(violationFingerprint));
          if (needsHistoryStep === undefined) {
            needsHistoryStep =
              Boolean(options.runOptions?.requireNonZeroUndo) ||
              (result.undoSteps > 0 &&
                result.violations.some(
                  (violation) => violation.kind === 'undo-redo-mismatch' || violation.kind === 'save-reload-mismatch'
                ));
          }
        }

        if (needsHistoryStep && result.undoSteps < 1) {
          return false;
        }

        const matched = options.matchViolation
          ? result.violations.filter((violation) => options.matchViolation!(violation, originalViolations!))
          : result.violations.filter((violation) => targetFingerprints!.has(violationFingerprint(violation)));
        if (matched.length > 0) {
          latestViolations = result.violations;
          latestDiagnostics = await readTargetDiagnostics(target, result.documentHash);
          latestTape = result.tape;
          return true;
        }
      }

      return false;
    },
    options.shrinkOptions
  );

  // Capture fresh diagnostics on the minimized sequence if verification was skipped and no failing evaluation ran yet.
  if (latestViolations.length === 0 && shrink.reproduced) {
    const target = await options.createTarget();
    if (options.fails) {
      const failed = await options.fails(shrink.minimized, target);
      if (failed) {
        latestViolations = [
          {
            kind: 'custom',
            message: `Custom failure predicate matched on ${shrink.minimized.length}-action sequence.`
          }
        ];
      }

      latestDiagnostics = await readTargetDiagnostics(target);
    } else {
      const result = await runGremlinSequence(target, shrink.minimized, options.runOptions);
      latestViolations = result.violations;
      latestDiagnostics = await readTargetDiagnostics(target, result.documentHash);
      latestTape = result.tape;
    }
  }

  const bundle = buildFailureBundle({
    seed: options.seed,
    originalLength: options.actions.length,
    sequence: shrink.minimized,
    shrinkSteps: shrink.evaluations,
    violations: latestViolations,
    diagnostics: latestDiagnostics,
    tape: latestTape,
    startDocument: options.startDocument,
    canvasOffset: options.canvasOffset,
    canvasTarget: options.canvasTarget,
    id: options.id,
    note: options.note,
    environment: options.environment,
    initial: options.initial,
    files: options.files
  });

  return { shrink, bundle };
}

async function finishRun(
  target: GremlinTarget,
  actions: readonly GremlinAction[],
  executionViolations: GremlinViolation[],
  strokeStats: GremlinStrokeStats,
  options: RunGremlinOptions,
  seed?: number
): Promise<GremlinRunResult> {
  const tape = await target.captureIntents?.(seed);
  const report = await checkGremlinInvariants(target, options);
  const violations = [...executionViolations, ...report.violations];

  if (options.customCheck) {
    const customFailure = await options.customCheck(target, actions);
    if (customFailure !== undefined) {
      violations.push({ kind: 'custom', message: customFailure });
    }
  }

  return {
    ok: violations.length === 0,
    ...(seed !== undefined ? { seed } : {}),
    actions,
    ...(tape && { tape }),
    violations,
    documentHash: report.documentHash,
    undoSteps: report.undoSteps,
    redoSteps: report.redoSteps,
    memory: report.memory,
    strokeStats
  };
}

async function executeAction(
  target: GremlinTarget,
  action: GremlinAction,
  step: number,
  strokeTracker: StrokeStatsTracker
): Promise<GremlinViolation | undefined> {
  if (action.kind === 'dispatch') {
    const outcome = await target.dispatch(
      action.id,
      action.params,
      action.layerIndex !== undefined ? { layerIndex: action.layerIndex } : undefined
    );

    // `disabled` is benign during shrinking when earlier setup actions have been removed.
    if (outcome.status === 'ok' || outcome.status === 'disabled' || outcome.status === 'committed' ||
        outcome.status === 'noop' ||
        (outcome.status === 'refused' && ['disabled', 'modal', 'missing-target'].includes(outcome.code)) ||
        (outcome.status === 'rolled-back' && outcome.canceledModal)) {
      return undefined;
    }

    const reason = 'reason' in outcome ? outcome.reason : 'message' in outcome ? outcome.message : undefined;
    return {
      kind: 'dispatch-error',
      message: `Step ${step}: operator "${action.id}" returned ${outcome.status}${reason ? ` (${reason})` : ''}.`,
      details: { step, id: action.id, status: outcome.status, message: reason }
    };
  }

  if (action.kind === 'stroke') {
    try {
      const outcome = await target.stroke(action);
      if (outcome?.applied === false) {
        return {
          kind: 'stroke-error',
          message: `Step ${step}: stroke with engine "${action.engine.id}" was not applied${outcome.skippedReason ? ` (${outcome.skippedReason})` : ''}.`,
          details: { step, engine: action.engine.id, skippedReason: outcome.skippedReason }
        };
      }

      if (outcome?.actualEngine !== undefined && outcome.actualEngine !== action.engine.id) {
        return {
          kind: 'stroke-error',
          message: `Step ${step}: requested brush engine "${action.engine.id}", but stroke executed with "${outcome.actualEngine}".`,
          details: {
            step,
            requestedEngine: action.engine.id,
            actualEngine: outcome.actualEngine,
            solverId: outcome.solverId,
            presetId: outcome.presetId
          }
        };
      }

      if (outcome?.solverId !== undefined && outcome.solverId !== action.engine.id) {
        return {
          kind: 'stroke-error',
          message: `Step ${step}: requested brush engine "${action.engine.id}", but runtime resolved solver "${outcome.solverId}".`,
          details: {
            step,
            requestedEngine: action.engine.id,
            solverId: outcome.solverId,
            resourceId: outcome.resourceId,
            presetId: outcome.presetId
          }
        };
      }

      strokeTracker.record(outcome?.actualEngine ?? action.engine.id, outcome ?? undefined);
      return undefined;
    } catch (cause) {
      return {
        kind: 'stroke-error',
        message: `Step ${step}: stroke with engine "${action.engine.id}" failed: ${formatError(cause)}`,
        details: { step, engine: action.engine.id }
      };
    }
  }

  if (!target.fault) {
    return undefined;
  }

  try {
    await target.fault(action.fault);
    return undefined;
  } catch (cause) {
    return {
      kind: 'trace-error',
      message: `Step ${step}: fault "${action.fault}" failed to recover: ${formatError(cause)}`,
      details: { step, fault: action.fault }
    };
  }
}

type StrokeStatsTracker = ReturnType<typeof createStrokeStatsTracker>;

function createStrokeStatsTracker() {
  let total = 0;
  const byEngine: Record<string, number> = {};
  const bySolver: Record<string, number> = {};
  let sampledAbrStrokes = 0;
  let unappliedSettingsStrokes = 0;

  return {
    record(engineId: string, outcome?: GremlinStrokeOutcome) {
      total++;
      byEngine[engineId] = (byEngine[engineId] ?? 0) + 1;
      if (outcome?.solverId !== undefined) {
        bySolver[outcome.solverId] = (bySolver[outcome.solverId] ?? 0) + 1;
      }

      if (outcome?.sampledAbr) {
        sampledAbrStrokes++;
      }

      if (outcome?.settingsApplied === false) {
        unappliedSettingsStrokes++;
      }
    },
    snapshot(): GremlinStrokeStats {
      return {
        total,
        byEngine: { ...byEngine },
        bySolver: { ...bySolver },
        sampledAbrStrokes,
        unappliedSettingsStrokes
      };
    }
  };
}

async function readTargetDiagnostics(
  target: GremlinTarget,
  fallbackHash?: string
): Promise<GremlinBundleDiagnostics> {
  const base = target.diagnostics ? await target.diagnostics() : {};
  const errors = await target.errors();
  let documentHash = base.documentHash ?? fallbackHash ?? null;

  if (documentHash === null) {
    try {
      documentHash = await target.documentHash();
    } catch {
      documentHash = null;
    }
  }

  return {
    ...base,
    documentHash,
    pageErrors: base.pageErrors ?? errors.pageErrors,
    consoleErrors: base.consoleErrors ?? errors.consoleErrors,
    gpuErrors: base.gpuErrors ?? errors.gpuErrors,
    errors: base.errors ?? errors.traceErrors
  };
}

function appendErrorViolations(
  violations: GremlinViolation[],
  seenKeys: Set<string>,
  errors: GremlinTargetErrors,
  stage: string
): void {
  const pushOnce = (kind: GremlinViolationKind, message: string, details?: Record<string, unknown>) => {
    const key = `${kind}:${message}`;
    if (seenKeys.has(key)) {
      return;
    }

    seenKeys.add(key);
    violations.push({ kind, message, details: { stage, ...details } });
  };

  for (const message of errors.pageErrors) {
    pushOnce('page-error', `Page error: ${message}`);
  }

  for (const message of errors.consoleErrors) {
    if (message.includes(strictReadUntrackedToken)) {
      pushOnce('strict-read-untracked', `Strict reactivity violation: ${message}`);
    } else {
      pushOnce('console-error', `Console error: ${message}`);
    }
  }

  for (const message of errors.untrackedReads ?? []) {
    pushOnce('strict-read-untracked', `Strict reactivity violation: ${message}`);
  }

  for (const entry of errors.gpuErrors) {
    pushOnce('gpu-error', `WebGPU error: ${formatError(entry)}`, { error: entry });
  }

  for (const entry of errors.traceErrors) {
    pushOnce('trace-error', `Runtime error: ${formatError(entry)}`, { error: entry });
  }
}

function appendMemoryViolations(
  violations: GremlinViolation[],
  memory: GremlinMemorySnapshot,
  budget: GremlinBudget | undefined,
  stage: string
): void {
  if (!budget) {
    return;
  }

  if (budget.maxTiles !== undefined && memory.tileCount > budget.maxTiles) {
    violations.push({
      kind: 'memory-budget',
      message: `Tile count ${memory.tileCount} exceeded budget ${budget.maxTiles} (${stage}).`,
      details: { stage, ...memory, budget }
    });
  }

  if (budget.maxTileBytes !== undefined && memory.tileBytes > budget.maxTileBytes) {
    violations.push({
      kind: 'memory-budget',
      message: `Tile memory ${memory.tileBytes} bytes exceeded budget ${budget.maxTileBytes} (${stage}).`,
      details: { stage, ...memory, budget }
    });
  }

  if (budget.maxGpuBytes !== undefined) {
    if (memory.gpuBytes === undefined) {
      violations.push({
        kind: 'memory-budget',
        message: `GPU memory budget ${budget.maxGpuBytes} bytes was configured, but target reported no gpuBytes telemetry (${stage}).`,
        details: { stage, ...memory, budget }
      });
    } else if (memory.gpuBytes > budget.maxGpuBytes) {
      violations.push({
        kind: 'memory-budget',
        message: `GPU memory ${memory.gpuBytes} bytes exceeded budget ${budget.maxGpuBytes} (${stage}).`,
        details: { stage, ...memory, budget }
      });
    }
  }
}

type DispatchCandidate = {
  readonly weight: number;
  readonly value: {
    readonly id: string;
    readonly build: (rng: SeededPrng, state?: GremlinTargetState) => GremlinDispatchAction;
  };
};

/** Builds the weighted set of enabled, precondition-safe operator dispatches for the current step. */
function buildDispatchCandidates(
  enabledById: ReadonlyMap<string, GremlinOperatorDescriptor>,
  state: GremlinTargetState | undefined,
  options: GremlinGeneratorOptions
): DispatchCandidate[] {
  const maxLayers = options.maxLayers ?? defaultMaxLayers;
  const maxGroups = options.maxGroups ?? defaultMaxGroups;
  const activeLayer = state?.layers.find((layer) => layer.id === state.activeId);
  const groupCount = state ? state.layers.filter((layer) => layer.kind === 'group').length : 0;
  const layerCount = state?.layers.length ?? 0;
  const candidates: DispatchCandidate[] = [];

  const allow = (
    id: string,
    weight: number,
    condition: boolean,
    build: (rng: SeededPrng, current?: GremlinTargetState) => GremlinDispatchAction = () => ({ kind: 'dispatch', id })
  ) => {
    if (condition && enabledById.has(id)) {
      candidates.push({ weight, value: { id, build } });
    }
  };

  // Tool switching
  allow('tool.choose', 3, true, (rng) => ({
    kind: 'dispatch',
    id: 'tool.choose',
    params: { tool: rng.pick(fuzzTools) }
  }));
  allow('tool.toggle', 2, true, (rng) => ({
    kind: 'dispatch',
    id: 'tool.toggle',
    params: { tool: rng.pick(fuzzToggleTools) }
  }));

  // Layer tree structure
  allow('layer.add', 4, !state || layerCount < maxLayers);
  allow('layer.addGroup', 2, !state || (layerCount < maxLayers && groupCount < maxGroups));
  allow('layer.duplicate', 2, !state || layerCount < maxLayers);
  allow('layer.delete', 3, true);
  allow('layer.mergeDown', 3, true);
  allow('layer.moveUp', 2, true);
  allow('layer.moveDown', 2, true);
  allow('layer.toggleAlphaLock', 2, !state || activeLayer?.kind !== 'group');
  allow('layer.toggleClip', 2, !state || activeLayer?.kind !== 'group');

  // Layer selection (position-indexed for deterministic replay across fresh sessions)
  allow('layer.select', 3, !state || layerCount > 1 || Boolean(activeLayer?.hasMask), (rng, current) => {
    if (!current || current.layers.length === 0) {
      return { kind: 'dispatch', id: 'layer.select', layerIndex: rng.int(0, 3), params: {} };
    }

    const layerIndex = rng.int(0, current.layers.length - 1);
    const chosen = current.layers[layerIndex]!;
    const target = chosen.hasMask && rng.bool(0.5) ? 'mask' : 'pixels';
    return { kind: 'dispatch', id: 'layer.select', layerIndex, params: { target } };
  });

  // Layer properties
  allow('layer.setVisibility', 3, true, (rng) => ({
    kind: 'dispatch',
    id: 'layer.setVisibility',
    params: { visible: rng.bool(0.75) }
  }));
  const opacity = documentOperations.opacity;
  allow(opacity.id, 3, true, (rng) => ({
    kind: 'dispatch',
    id: opacity.id,
    params: { opacity: pickOpacity(rng) } satisfies z.input<typeof opacity.params>
  }));
  allow('layer.setBlend', 3, true, (rng) => ({
    kind: 'dispatch',
    id: 'layer.setBlend',
    params: { blend: rng.pick(activeLayer?.kind === 'group' ? groupBlendModes : rasterBlendModes) }
  }));
  allow('layer.toggleLinearBlending', 1, true);

  // Layer masks
  allow('layer.addMask', 3, !state || (activeLayer !== undefined && !activeLayer.hasMask));
  allow('layer.deleteMask', 2, !state || Boolean(activeLayer?.hasMask));
  allow('layer.applyMask', 2, !state || (activeLayer?.kind === 'raster' && activeLayer.hasMask));
  allow('layer.setMaskOverlay', 1, !state || Boolean(activeLayer?.hasMask), (rng) => ({
    kind: 'dispatch',
    id: 'layer.setMaskOverlay',
    params: { enabled: rng.bool() }
  }));
  allow('layer.setMaskPaint', 2, !state || Boolean(activeLayer?.hasMask), (rng) => ({
    kind: 'dispatch',
    id: 'layer.setMaskPaint',
    params: { paint: rng.pick(['reveal', 'hide'] as const) }
  }));

  // Selections and clear
  allow('selection.selectAll', 2, true);
  allow('selection.deselect', 2, true);
  allow('selection.invert', 2, true);
  allow('selection.setTool', 1, true, (rng) => ({
    kind: 'dispatch',
    id: 'selection.setTool',
    params: { tool: rng.pick(selectionSubTools) }
  }));
  allow('selection.copy', 2, !state || state.activePaintable);
  allow('selection.cut', 2, !state || state.activePaintable);
  allow('selection.delete', 2, !state || state.activePaintable);
  allow('selection.paste', 2, !state || (state.activePaintable && Boolean(state.hasClipboard)));

  // Transforms (only open when active raster layer has pixels and no linked mask)
  const canStartTransform =
    !state ||
    (state.activePaintable &&
      state.activeTarget === 'layer' &&
      !state.transformActive &&
      activeLayer?.kind === 'raster' &&
      !activeLayer.hasMask &&
      activeLayer.hasPaint !== false);
  allow('transform.toggle', 2, canStartTransform);
  allow('transform.confirm', 4, !state || Boolean(state.transformActive));
  allow('transform.cancel', 4, !state || Boolean(state.transformActive));

  // History
  allow(documentOperations.undo.id, 4, !state || state.transformActive || state.canUndo !== false);
  allow('history.redo', 3, !state || state.canRedo !== false);

  // Brush, color, camera, symmetry
  allow('brush.setSize', 2, true, (rng) => ({
    kind: 'dispatch',
    id: 'brush.setSize',
    params: { size: rng.pick(brushSizes) }
  }));
  allow('brush.scaleSize', 1, true, (rng) => ({
    kind: 'dispatch',
    id: 'brush.scaleSize',
    params: { factor: rng.pick(brushScaleFactors) }
  }));
  allow('brush.setOpacity', 2, true, (rng) => ({
    kind: 'dispatch',
    id: 'brush.setOpacity',
    params: { opacity: pickOpacity(rng) }
  }));
  allow('color.set', 2, true, (rng) => ({
    kind: 'dispatch',
    id: 'color.set',
    params: { color: rng.pick(paletteColors) }
  }));
  allow('color.swap', 1, true);
  allow('color.reset', 1, true);
  allow('camera.zoomBy', 1, true, (rng) => ({
    kind: 'dispatch',
    id: 'camera.zoomBy',
    params: { factor: rng.pick(cameraZoomFactors) }
  }));
  allow('camera.resetZoom', 1, true);
  allow('camera.toggleMirror', 1, true);
  allow('camera.reset', 1, true);
  allow('symmetry.toggle', 1, true);
  allow('symmetry.setMode', 1, true, (rng) => ({
    kind: 'dispatch',
    id: 'symmetry.setMode',
    params: { mode: rng.pick(symmetryModes) }
  }));

  return candidates;
}

/** Generates a synthetic stroke covering regular curves, single-point taps, micro-strokes, zig-zags, and edge strokes. */
function generateStrokeAction(
  rng: SeededPrng,
  engines: readonly GremlinBrushEngineSpec[],
  canvas: { readonly width: number; readonly height: number },
  activeTarget?: 'layer' | 'mask'
): GremlinStrokeAction {
  const compatible =
    activeTarget === 'mask'
      ? engines.filter((entry) => entry.maskCompatible ?? entry.id === 'round')
      : engines;
  const pool = compatible.length > 0 ? compatible : engines;
  const spec = rng.weighted(
    pool.map((entry) => ({ value: entry, weight: entry.weight ?? 1 }))
  );
  const style = rng.weighted([
    { value: 'curve' as const, weight: 4 },
    { value: 'zigzag' as const, weight: 3 },
    { value: 'tap' as const, weight: 2 },
    { value: 'micro' as const, weight: 2 },
    { value: 'edge' as const, weight: 2 }
  ]);
  const margin = Math.max(8, Math.min(48, Math.min(canvas.width, canvas.height) * 0.1));
  const points = buildStrokePoints(rng, style, canvas.width, canvas.height, margin);

  const supportsEraser = spec.supportsEraser ?? true;

  return {
    kind: 'stroke',
    points,
    engine: {
      id: spec.id,
      settings: spec.settings ? { ...spec.settings } : {}
    },
    pointerType: rng.bool(0.85) ? 'pen' : 'mouse',
    tool: supportsEraser && rng.bool(0.2) ? 'eraser' : 'brush'
  };
}

function buildStrokePoints(
  rng: SeededPrng,
  style: 'curve' | 'zigzag' | 'tap' | 'micro' | 'edge',
  width: number,
  height: number,
  margin: number
): GremlinStrokePoint[] {
  const clampX = (value: number) => round2(Math.max(2, Math.min(width - 2, value)));
  const clampY = (value: number) => round2(Math.max(2, Math.min(height - 2, value)));
  const startX =
    style === 'edge'
      ? rng.pick([4, width - 4, rng.float(margin, width - margin)])
      : rng.float(margin, Math.max(margin + 1, width - margin));
  const startY =
    style === 'edge'
      ? rng.pick([4, height - 4, rng.float(margin, height - margin)])
      : rng.float(margin, Math.max(margin + 1, height - margin));

  if (style === 'tap') {
    return [
      {
        x: clampX(startX),
        y: clampY(startY),
        pressure: pickPressure(rng),
        tiltX: rng.int(-60, 60),
        tiltY: rng.int(-60, 60),
        time: 0
      }
    ];
  }

  if (style === 'micro') {
    return [
      {
        x: clampX(startX),
        y: clampY(startY),
        pressure: pickPressure(rng),
        tiltX: rng.int(-30, 30),
        tiltY: rng.int(-30, 30),
        time: 0
      },
      {
        x: clampX(startX + rng.float(-3, 3)),
        y: clampY(startY + rng.float(-3, 3)),
        pressure: pickPressure(rng),
        tiltX: rng.int(-30, 30),
        tiltY: rng.int(-30, 30),
        time: rng.int(4, 16)
      }
    ];
  }

  const count = style === 'zigzag' ? rng.int(5, 10) : rng.int(4, 8);
  const points: GremlinStrokePoint[] = [];
  let x = startX;
  let y = startY;
  let time = 0;
  let heading = rng.float(0, Math.PI * 2);
  const stepLength = Math.min(width, height) * rng.float(0.04, 0.11);

  for (let index = 0; index < count; index++) {
    const t = count > 1 ? index / (count - 1) : 0;
    const pressure =
      style === 'curve'
        ? round2(Math.max(0.01, Math.min(1, Math.sin(t * Math.PI) * 0.85 + 0.15)))
        : pickPressure(rng);

    points.push({
      x: clampX(x),
      y: clampY(y),
      pressure,
      tiltX: rng.int(-60, 60),
      tiltY: rng.int(-60, 60),
      time
    });

    heading += style === 'zigzag' ? rng.pick([-1.8, -1.2, 1.2, 1.8]) : rng.float(-0.45, 0.45);
    x += Math.cos(heading) * stepLength;
    y += Math.sin(heading) * stepLength;
    time += rng.int(8, 28);
  }

  return points;
}

function pickPressure(rng: SeededPrng): number {
  if (rng.bool(0.3)) {
    return rng.pick(edgePressures);
  }

  return round2(rng.float(0.05, 1));
}

function pickOpacity(rng: SeededPrng): number {
  if (rng.bool(0.4)) {
    return rng.pick(edgeOpacities);
  }

  return round2(rng.float(0.1, 1));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }

  return String(error);
}

const strictReadUntrackedToken = 'STRICT_READ_UNTRACKED';
const defaultCanvasSize = { width: 640, height: 480 };
const defaultFaultProbability = 0.04;
const defaultStrokeProbability = 0.35;
const defaultMaxLayers = 8;
const defaultMaxGroups = 3;

const fuzzTools = ['brush', 'eraser', 'lasso'] as const;
const fuzzToggleTools = ['eraser', 'lasso'] as const;
const selectionSubTools = ['lasso', 'polygon', 'rectangle', 'ellipse', 'wand'] as const;
const rasterBlendModes = ['normal', 'multiply', 'screen', 'overlay'] as const;
const groupBlendModes = ['pass-through', 'normal', 'multiply', 'screen', 'overlay'] as const;
const symmetryModes = ['off', 'vertical', 'horizontal', 'dual', 'radial'] as const;
const brushSizes = [1, 4, 14, 28, 56, 96] as const;
const brushScaleFactors = [0.6, 0.8, 1.25, 1.5] as const;
const cameraZoomFactors = [0.8, 0.9, 1.15, 1.3] as const;
const edgePressures = [0, 0.01, 0.25, 0.5, 1] as const;
const edgeOpacities = [0, 0.25, 0.5, 0.75, 1] as const;
const paletteColors = ['#1f2937', '#d9480f', '#2b8a3e', '#1971c2', '#e8590c', '#ffffff'] as const;
