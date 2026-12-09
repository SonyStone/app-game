import type { LayerTileHashes } from '../debugProtocol';
import { parseIntentTape, type PaintIntentTape } from '../intentLog/tape';
import type { GremlinAction, GremlinStrokeAction, GremlinViolation } from './gremlin';

/** Version of the `actions` extension carried on {@link GremlinFailureBundle}. */
export const gremlinBundleVersion = 1;

/** Matches Phase 0 `InputRecording.version` (`apps/paint/src/features/recording/inputRecording.ts`). */
export const gremlinRecordingVersion = 1;

/** Default filename stored in `recording.files.document` when a starting `.paint` snapshot is embedded. */
export const gremlinStartDocumentFile = 'start.paint';

/**
 * Default canvas target description matching `describeTarget(canvas)` in `inputRecording.ts` for `PaintCanvas.tsx`'s
 * `aria-label` (truncated at 40 characters with an ellipsis).
 */
export const defaultCanvasTarget = 'canvas[aria-label="Drawing canvas. Draw with a pen or mouse…"]';

/**
 * Replayable gremlin failure bundle combining three compatible layers:
 * - Top-level diagnostic fields (`commands`, `events`, `gpuErrors`, `errors`, `state`, `layerTileHashes`,
 *   `documentHash`, `pageErrors`, `consoleErrors`) match Phase 0's `failure-bundle.json` (`fixtures.ts`).
 * - `recording` is a genuine Phase 0 `InputRecording` (`version: 1`) for **pointer input replay only**: pointer events
 *   carry viewport CSS coordinates (`canvasOffset + point`) and matching `describeTarget` labels, with `files.document`
 *   pointing to `start.paint` whenever `startDocument` is present. Because Phase 0 `dispatchRecording` skips
 *   `kind: 'command'` observation entries, `readRecording` + `window.__paintDebug.replayRecording` reproduces pointer
 *   strokes only and does NOT execute operator dispatches, preset/engine switches, or fault injections.
 * - `actions` is the **complete, lossless replay channel**: a versioned (`version: 1`) {@link GremlinAction} sequence
 *   carrying every state-changing action (operator dispatches, brush engine/preset selections, synthetic strokes, and
 *   fault injections) replayed in exact order from `startDocument` by `replayGremlinBundle`.
 */
export type GremlinFailureBundle = {
  readonly commands: readonly unknown[];
  readonly events: readonly unknown[];
  readonly gpuErrors: readonly unknown[];
  readonly errors: readonly unknown[];
  readonly state: unknown | null;
  readonly layerTileHashes: LayerTileHashes | null;
  readonly documentHash: string | null;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  /** Base64-encoded starting `.paint` document; restored by `replayGremlinBundle` and written as `start.paint`. */
  readonly startDocument?: string;
  /** Genuine Phase 0 `InputRecording` (`version: 1`) reproducing pointer input only via `readRecording` / `replayRecording`. */
  readonly recording: GremlinRecordingSnapshot;
  /** Engine inputs captured from the failing run. Source actions still drive shrinking. */
  readonly tape?: PaintIntentTape;
  /** Complete, lossless versioned gremlin action sequence (dispatches, engine switches, strokes, faults) replayed by `replayGremlinBundle`. */
  readonly actions: GremlinFailureActions;
};

/** Versioned gremlin action payload embedded in {@link GremlinFailureBundle.actions}. */
export type GremlinFailureActions = {
  /** Schema version; readers reject unknown versions. */
  readonly version: typeof gremlinBundleVersion;
  /** Normalized PRNG seed that generated the original failing session. */
  readonly seed: number;
  /** Number of actions in the original failing sequence before shrinking. */
  readonly originalLength: number;
  /** Minimal reproducing sequence after delta-debugging shrinking (or the original sequence if unshrunk). */
  readonly sequence: readonly GremlinAction[];
  /** Number of predicate evaluations run while shrinking (`0` when unshrunk). */
  readonly shrinkSteps: number;
  /** Invariant violations observed on the reproducing sequence. */
  readonly violations: readonly GremlinViolation[];
};

/**
 * Environment-agnostic mirror of Phase 0 `InputRecording` (`apps/paint/src/features/recording/inputRecording.ts`).
 * Structurally identical so `recording.json` + `start.paint` can be loaded by `readRecording` and replayed by
 * `window.__paintDebug.replayRecording`.
 */
export type GremlinRecordingSnapshot = {
  readonly version: typeof gremlinRecordingVersion;
  readonly id: string;
  readonly startedAt: string;
  readonly duration: number;
  readonly note: string;
  readonly environment: GremlinRecordingEnvironment;
  readonly initial: Record<string, unknown>;
  readonly files: { readonly document?: string; readonly startView?: string; readonly endView?: string };
  readonly events: readonly GremlinRecordingEvent[];
};

/** Viewport and device properties matching Phase 0 `RecordingEnvironment`. */
export type GremlinRecordingEnvironment = {
  readonly userAgent: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly devicePixelRatio: number;
  readonly maxTouchPoints: number;
  readonly rawPointerUpdates: boolean;
};

/** Subset of Phase 0 `RecordedEvent` emitted when projecting gremlin actions into an `InputRecording`. */
export type GremlinRecordingEvent =
  | {
      readonly time: number;
      readonly kind: 'pointer';
      readonly type: 'pointerdown' | 'pointermove' | 'pointerup';
      readonly pointerId: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;
      readonly button: number;
      readonly buttons: number;
      readonly clientX: number;
      readonly clientY: number;
      readonly pressure: number;
      readonly tangentialPressure: number;
      readonly tiltX: number;
      readonly tiltY: number;
      readonly twist: number;
      readonly altitudeAngle: number;
      readonly azimuthAngle: number;
      readonly width: number;
      readonly height: number;
      readonly target?: string;
    }
  | {
      readonly time: number;
      readonly kind: 'command';
      readonly command: unknown;
    };

/** Canvas origin in viewport CSS pixels used to convert canvas-relative stroke points to viewport `clientX`/`clientY`. */
export type GremlinCanvasOffset = {
  readonly left: number;
  readonly top: number;
};

/** Optional diagnostic snapshot collected from a target when assembling a failure bundle. */
export type GremlinBundleDiagnostics = {
  readonly commands?: readonly unknown[];
  readonly events?: readonly unknown[];
  readonly gpuErrors?: readonly unknown[];
  readonly errors?: readonly unknown[];
  readonly state?: unknown | null;
  readonly layerTileHashes?: LayerTileHashes | null;
  readonly documentHash?: string | null;
  readonly pageErrors?: readonly string[];
  readonly consoleErrors?: readonly string[];
};

/** Inputs to {@link buildFailureBundle}. */
export type BuildFailureBundleOptions = {
  readonly seed: number;
  readonly originalLength: number;
  readonly sequence: readonly GremlinAction[];
  readonly violations: readonly GremlinViolation[];
  readonly shrinkSteps?: number;
  readonly diagnostics?: GremlinBundleDiagnostics;
  readonly tape?: PaintIntentTape;
  /** Base64-encoded `.paint` starting document restored before replaying `sequence` or `recording`. */
  readonly startDocument?: string;
  /** Canvas origin in viewport CSS pixels (`canvas.getBoundingClientRect()`); defaults to `{ left: 0, top: 0 }`. */
  readonly canvasOffset?: GremlinCanvasOffset;
  /** Target description matching `describeTarget(canvas)`; defaults to {@link defaultCanvasTarget}. */
  readonly canvasTarget?: string;
  readonly id?: string;
  readonly startedAt?: string;
  readonly note?: string;
  readonly environment?: Partial<GremlinRecordingEnvironment>;
  readonly initial?: Record<string, unknown>;
  readonly files?: GremlinRecordingSnapshot['files'];
};

/**
 * Builds a JSON-serializable {@link GremlinFailureBundle} carrying Phase 0 failure-bundle diagnostics, a genuine
 * `version: 1` `InputRecording` (pointer input only, for Phase 0 `readRecording` / `replayRecording`), the base64
 * `startDocument`, and the complete versioned `actions` channel replayed deterministically by `replayGremlinBundle`.
 */
export function buildFailureBundle(options: BuildFailureBundleOptions): GremlinFailureBundle {
  const {
    seed,
    originalLength,
    sequence,
    violations,
    shrinkSteps = 0,
    diagnostics = {},
    tape,
    startDocument,
    canvasOffset = defaultCanvasOffset,
    canvasTarget = defaultCanvasTarget,
    startedAt = new Date().toISOString(),
    files = {}
  } = options;
  const normalizedSeed = seed >>> 0;
  const id = options.id ?? `gremlin-seed-${normalizedSeed}`;
  const note =
    options.note ??
    (violations.length > 0
      ? `Gremlin failure (seed ${normalizedSeed}): ${violations.map((entry) => entry.message).join('; ')}`
      : `Gremlin failure bundle (seed ${normalizedSeed})`);
  const { events: recordingEvents, duration } = projectActionsToRecordingEvents(sequence, canvasOffset, canvasTarget);
  const environment: GremlinRecordingEnvironment = {
    userAgent: options.environment?.userAgent ?? 'gremlin-fuzzer',
    viewport: options.environment?.viewport ?? { width: 1280, height: 720 },
    devicePixelRatio: options.environment?.devicePixelRatio ?? 1,
    maxTouchPoints: options.environment?.maxTouchPoints ?? 1,
    rawPointerUpdates: options.environment?.rawPointerUpdates ?? false
  };
  const recordingFiles: GremlinRecordingSnapshot['files'] = {
    ...(startDocument !== undefined ? { document: gremlinStartDocumentFile } : {}),
    ...files
  };

  return {
    commands: diagnostics.commands ? [...diagnostics.commands] : [],
    events: diagnostics.events ? [...diagnostics.events] : [],
    gpuErrors: diagnostics.gpuErrors ? [...diagnostics.gpuErrors] : [],
    errors: diagnostics.errors ? [...diagnostics.errors] : [],
    state: diagnostics.state ?? null,
    layerTileHashes: diagnostics.layerTileHashes ?? null,
    documentHash: diagnostics.documentHash ?? null,
    pageErrors: diagnostics.pageErrors ? [...diagnostics.pageErrors] : [],
    consoleErrors: diagnostics.consoleErrors ? [...diagnostics.consoleErrors] : [],
    ...(startDocument !== undefined ? { startDocument } : {}),
    ...(tape && { tape }),
    recording: {
      version: gremlinRecordingVersion,
      id,
      startedAt,
      duration,
      note,
      environment,
      initial: options.initial ? { ...options.initial } : {},
      files: recordingFiles,
      events: recordingEvents
    },
    actions: {
      version: gremlinBundleVersion,
      seed: normalizedSeed,
      originalLength,
      sequence: sequence.map((action) => cloneJson(action)),
      shrinkSteps,
      violations: violations.map((violation) => cloneJson(violation))
    }
  };
}

/**
 * Parses a JSON-encoded {@link GremlinFailureBundle} and validates its `recording`, `actions`, and `startDocument`
 * fields. Throws if the payload is malformed or uses an unsupported schema version.
 */
export function parseFailureBundle(json: string): GremlinFailureBundle {
  const parsed: unknown = JSON.parse(json);
  if (!isRecord(parsed)) {
    throw new Error('Gremlin failure bundle must be a JSON object.');
  }

  const recording = parsed.recording;
  if (!isRecord(recording) || recording.version !== gremlinRecordingVersion || !Array.isArray(recording.events)) {
    throw new Error(`Unsupported or malformed recording payload (expected version ${gremlinRecordingVersion}).`);
  }

  const actions = parsed.actions;
  if (!isRecord(actions) || actions.version !== gremlinBundleVersion || !Array.isArray(actions.sequence)) {
    throw new Error(`Unsupported or malformed gremlin actions payload (expected version ${gremlinBundleVersion}).`);
  }

  if (parsed.startDocument !== undefined && typeof parsed.startDocument !== 'string') {
    throw new Error('Malformed gremlin failure bundle: startDocument must be a base64 string when present.');
  }
  if (parsed.tape !== undefined) {
    parsed.tape = parseIntentTape(parsed.tape);
  }

  return parsed as unknown as GremlinFailureBundle;
}

/**
 * Projects gremlin actions onto a monotonic Phase 0 `InputRecording` timeline: strokes become `pointerdown` /
 * `pointermove` / `pointerup` events in viewport CSS coordinates, and non-pointer actions become `command`
 * observation entries. Phase 0 `dispatchRecording` replays pointer events only and skips `command` entries; full
 * mixed-action replay executes the lossless `actions` channel via `replayGremlinBundle`.
 */
function projectActionsToRecordingEvents(
  actions: readonly GremlinAction[],
  canvasOffset: GremlinCanvasOffset,
  canvasTarget: string
): {
  readonly events: GremlinRecordingEvent[];
  readonly duration: number;
} {
  const events: GremlinRecordingEvent[] = [];
  let cursor = 0;

  for (const action of actions) {
    if (action.kind === 'stroke') {
      cursor = appendStrokeEvents(events, action, cursor, canvasOffset, canvasTarget);
    } else if (action.kind === 'dispatch') {
      events.push({
        time: cursor,
        kind: 'command',
        command: {
          type: 'operator',
          id: action.id,
          ...(action.params !== undefined ? { params: action.params } : {}),
          ...(action.layerIndex !== undefined ? { layerIndex: action.layerIndex } : {})
        }
      });
      cursor += stepSpacingMs;
    } else {
      events.push({
        time: cursor,
        kind: 'command',
        command: { type: 'fault', fault: action.fault }
      });
      cursor += stepSpacingMs;
    }
  }

  return { events, duration: cursor };
}

function appendStrokeEvents(
  events: GremlinRecordingEvent[],
  action: GremlinStrokeAction,
  startTime: number,
  canvasOffset: GremlinCanvasOffset,
  canvasTarget: string
): number {
  events.push({
    time: startTime,
    kind: 'command',
    command: {
      type: 'stroke-engine',
      engine: action.engine,
      ...(action.tool !== undefined ? { tool: action.tool } : {})
    }
  });

  if (action.points.length === 0) {
    return startTime + stepSpacingMs;
  }

  const origin = action.points[0]!.time;
  const pointerType = action.pointerType ?? 'pen';
  let latest = startTime;

  action.points.forEach((point, index) => {
    const time = startTime + Math.max(0, point.time - origin);
    latest = Math.max(latest, time);
    const type = index === 0 ? 'pointerdown' : 'pointermove';
    events.push(makePointerEvent(type, point, time, pointerType, canvasOffset, canvasTarget));
  });

  const last = action.points.at(-1)!;
  events.push(makePointerEvent('pointerup', last, latest, pointerType, canvasOffset, canvasTarget));
  return latest + stepSpacingMs;
}

function makePointerEvent(
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  point: GremlinStrokeAction['points'][number],
  time: number,
  pointerType: string,
  canvasOffset: GremlinCanvasOffset,
  canvasTarget: string
): Extract<GremlinRecordingEvent, { kind: 'pointer' }> {
  return {
    time,
    kind: 'pointer',
    type,
    pointerId: syntheticPointerId,
    pointerType,
    isPrimary: true,
    button: type === 'pointermove' ? -1 : 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: canvasOffset.left + point.x,
    clientY: canvasOffset.top + point.y,
    pressure: type === 'pointerup' ? 0 : point.pressure,
    tangentialPressure: 0,
    tiltX: point.tiltX ?? 0,
    tiltY: point.tiltY ?? 0,
    twist: 0,
    altitudeAngle: Math.PI / 2,
    azimuthAngle: 0,
    width: 1,
    height: 1,
    ...(type === 'pointermove' ? {} : { target: canvasTarget })
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const defaultCanvasOffset: GremlinCanvasOffset = { left: 0, top: 0 };

/** Matches the synthetic pointer ID used by `paintDebug.ts`. */
const syntheticPointerId = 2_147_483_647;

/** Nominal millisecond advance between discrete gremlin actions on the projected recording timeline. */
const stepSpacingMs = 16;
