import type { LayerTileHashes } from '../debugProtocol';
import type { GremlinAction, GremlinStrokeAction, GremlinViolation } from './gremlin';

/** Version of the `actions` extension carried on {@link GremlinFailureBundle}. */
export const gremlinBundleVersion = 1;

/** Matches Phase 0 `InputRecording.version` (`apps/paint/src/features/recording/inputRecording.ts`). */
export const gremlinRecordingVersion = 1;

/**
 * Phase 0 Failure Bundle (`apps/paint/tests/e2e/support/fixtures.ts`) combined with a Phase 0 `InputRecording`
 * snapshot (`apps/paint/src/features/recording/inputRecording.ts`) and a versioned `actions` extension.
 *
 * Phase 0 `InputRecording.events` captures DOM pointer/key/wheel/command records and cannot directly replay operator
 * dispatches or fault injections. To stay compatible with existing failure-bundle and recording-replay consumers
 * without inventing a separate format:
 * - Top-level diagnostic fields (`commands`, `events`, `gpuErrors`, `errors`, `state`, `layerTileHashes`,
 *   `documentHash`, `pageErrors`, `consoleErrors`) match the Phase 0 `failure-bundle.json` shape.
 * - `recording` carries a valid `version: 1` `InputRecording` payload where strokes materialize as `pointer` events
 *   and operator dispatches/faults materialize as `command` timeline entries.
 * - `actions` carries the versioned (`version: 1`), lossless {@link GremlinAction} sequence that `replayGremlinBundle`
 *   replays deterministically against any {@link GremlinTarget}.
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
  /** Phase 0 `InputRecording`-compatible timeline derived from the minimal action sequence. */
  readonly recording: GremlinRecordingSnapshot;
  /** Versioned replayable gremlin action sequence and shrink metadata. */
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
 * Kept structurally identical so recordings can be inspected or replayed by Phase 0 tooling.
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

/** Subset of Phase 0 `RecordedEvent` produced when projecting gremlin actions to a recording timeline. */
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
  readonly id?: string;
  readonly startedAt?: string;
  readonly note?: string;
  readonly environment?: Partial<GremlinRecordingEnvironment>;
  readonly initial?: Record<string, unknown>;
  readonly files?: GremlinRecordingSnapshot['files'];
};

/**
 * Builds a replayable JSON-serializable {@link GremlinFailureBundle} compatible with both Phase 0's
 * `failure-bundle.json` and `InputRecording` (`version: 1`).
 */
export function buildFailureBundle(options: BuildFailureBundleOptions): GremlinFailureBundle {
  const {
    seed,
    originalLength,
    sequence,
    violations,
    shrinkSteps = 0,
    diagnostics = {},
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
  const { events: recordingEvents, duration } = projectActionsToRecordingEvents(sequence);
  const environment: GremlinRecordingEnvironment = {
    userAgent: options.environment?.userAgent ?? 'gremlin-fuzzer',
    viewport: options.environment?.viewport ?? { width: 1280, height: 720 },
    devicePixelRatio: options.environment?.devicePixelRatio ?? 1,
    maxTouchPoints: options.environment?.maxTouchPoints ?? 1,
    rawPointerUpdates: options.environment?.rawPointerUpdates ?? false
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
    recording: {
      version: gremlinRecordingVersion,
      id,
      startedAt,
      duration,
      note,
      environment,
      initial: options.initial ? { ...options.initial } : {},
      files: { ...files },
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
 * Parses a JSON-encoded {@link GremlinFailureBundle} and validates both its `recording` and `actions` schema versions.
 * Throws if the payload is malformed or uses an unsupported version.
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

  return parsed as unknown as GremlinFailureBundle;
}

/**
 * Projects gremlin actions onto a monotonic Phase 0 `InputRecording` timeline: strokes become `pointerdown` /
 * `pointermove` / `pointerup` events, and operator dispatches or faults become `command` entries.
 */
function projectActionsToRecordingEvents(actions: readonly GremlinAction[]): {
  readonly events: GremlinRecordingEvent[];
  readonly duration: number;
} {
  const events: GremlinRecordingEvent[] = [];
  let cursor = 0;

  for (const action of actions) {
    if (action.kind === 'stroke') {
      cursor = appendStrokeEvents(events, action, cursor);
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
  startTime: number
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
    events.push(makePointerEvent(type, point, time, pointerType));
  });

  const last = action.points.at(-1)!;
  events.push(makePointerEvent('pointerup', last, latest + 1, pointerType));
  return latest + stepSpacingMs;
}

function makePointerEvent(
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  point: GremlinStrokeAction['points'][number],
  time: number,
  pointerType: string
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
    clientX: point.x,
    clientY: point.y,
    pressure: type === 'pointerup' ? 0 : point.pressure,
    tangentialPressure: 0,
    tiltX: point.tiltX ?? 0,
    tiltY: point.tiltY ?? 0,
    twist: 0,
    altitudeAngle: Math.PI / 2,
    azimuthAngle: 0,
    width: 1,
    height: 1,
    ...(type === 'pointermove' ? {} : { target: 'canvas[aria-label="Drawing canvas"]' })
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Matches the synthetic pointer ID used by `paintDebug.ts`. */
const syntheticPointerId = 2_147_483_647;

/** Nominal millisecond advance between discrete gremlin actions on the projected recording timeline. */
const stepSpacingMs = 16;
