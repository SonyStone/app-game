import type { BrushResourceReader } from '@app-game/abr-paint/resources';
import { freezePlainData } from '../documentFeatures';
import type { Brush } from '../brush';
import type { Camera } from '../camera';
import type { BrushEngine, BrushStrokeRenderer, PaintRenderer } from '../composition/contracts';
import { createResourceSession } from '../composition/resourceSession';
import type { SelectionMask } from '../selectionMask';
import type { StrokeProcessor } from '../strokeProcessors';
import { planeHash } from '../tileHash';

/** Contact-time inputs shared by the initial and replacement sessions. */
export type StrokeExecutionPlan = Readonly<{
  /** Bump when a built-in recipe changes how the same inputs are executed. */
  recipeVersion: number;
  target: Readonly<{ type: 'pixels' | 'mask'; id: string }>;
  documentRevision: number;
  brush: Readonly<Brush>;
  engineId: string;
  processorId: string;
  /** Null for an engine that produces its own output without a renderer solver. */
  solverId: string | null;
  resourceIds: readonly string[];
  /** The renderer's primary sampled resource, for stroke receipts. */
  resourceId?: string;
  seed: number;
  clip: SelectionMask | undefined;
  brushLod: number;
  adaptiveQuality: boolean;
  view: Readonly<Camera>;
  modifiers: Parameters<BrushEngine>[0]['modifiers'];
  /** The immutable values of features that decorate this contact, including symmetry when installed. */
  features: Readonly<Record<string, unknown>>;
}>;

/** Replaces the clip reference with a coverage digest for portable plan comparison. */
export function recordedStrokePlan({ clip, ...plan }: StrokeExecutionPlan) {
  return { ...plan, clip: clip ? planeHash(clip.tiles, clip.outside) : null };
}

type ContactInputs = Omit<StrokeExecutionPlan, 'recipeVersion' | 'solverId' | 'resourceIds' | 'resourceId'>;
type ContactContext = Pick<Parameters<BrushEngine>[0], 'layer' | 'layers' | 'historySource'>;
type BeginArgs = Parameters<BrushStrokeRenderer['begin']>;

/**
 * Resolves the solver and pins the engine's resources during synchronous session construction, before any samples.
 * The negotiated renderer inputs and resource scope survive the replacement session's cancellation boundary.
 */
export function compileStrokeContact(
  inputs: ContactInputs,
  context: ContactContext,
  engine: BrushEngine,
  initialProcessor: StrokeProcessor,
  renderer: BrushStrokeRenderer,
  clipRenderer: PaintRenderer['clipStroke'],
  scope: BrushResourceReader & { release(): void }
) {
  const ids = new Set<string>();
  let locked = false;
  let initialBegin: Readonly<BeginArgs> | undefined;
  let setup: { replacing: boolean; began: boolean } | undefined;
  // The engine borrows one brush and renderer throughout the contact. Opaque settings in the plan stay private.
  const brush = freezePlainData(structuredClone(inputs.brush));
  const strokeRenderer = { ...renderer, begin } satisfies BrushStrokeRenderer;
  try {
    const session = start(inputs, initialProcessor, false);
    locked = true;
    const tip = tipResourceId(initialBegin?.[3]);
    const plan: StrokeExecutionPlan = Object.freeze({
      ...inputs,
      recipeVersion: 1,
      solverId: initialBegin ? initialBegin[2] ?? 'round' : null,
      resourceIds: Object.freeze([...ids].sort()),
      ...(tip === undefined ? {} : { resourceId: tip })
    });
    return { session, contact: { plan, replace: (processor: StrokeProcessor) => start(plan, processor, true), release: scope.release } };
  } catch (error) {
    scope.release();
    throw error;
  }

  function start(snapshot: ContactInputs, processor: StrokeProcessor, replace: boolean) {
    clipRenderer(snapshot.clip);
    const starting = { replacing: replace, began: false };
    setup = starting;
    const pinned = replace ? new Set<string>() : ids;
    const cache = { open: () => ({ get, release() {} }) };
    try {
      const session = createResourceSession(cache, (resources) => engine({
        ...context, brush, settings: brush.engine?.settings, processor,
        seed: snapshot.seed, lod: snapshot.brushLod, adaptiveQuality: snapshot.adaptiveQuality,
        view: snapshot.view, modifiers: snapshot.modifiers,
        resources, renderer: strokeRenderer
      }));
      if (replace && (starting.began !== Boolean(initialBegin) || pinned.size !== ids.size)) {
        starting.began = false;
        session.cancel();
        throw new Error(`Stroke engine "${inputs.engineId}" changed its solver or resources during replacement.`);
      }
      return session;
    } catch (error) {
      if (starting.began) {
        try {
          renderer.cancel();
        } catch (cancellation) {
          throw new AggregateError([error, cancellation], 'Stroke setup and cancellation both failed.');
        }
      }
      throw error;
    } finally {
      setup = undefined;
    }

    function get(id: string) {
      if (locked && !ids.has(id)) {
        throw new Error(`Stroke engine "${inputs.engineId}" requested unplanned resource "${id}".`);
      }
      const value = scope.get(id);
      pinned.add(id);
      return value;
    }
  }

  function begin(...args: BeginArgs) {
    if (!setup || setup.began) {
      throw new Error(`Stroke engine "${inputs.engineId}" must select its solver once at contact.`);
    }
    if (setup.replacing && (!initialBegin || (args[2] ?? 'round') !== (initialBegin[2] ?? 'round'))) {
      throw new Error(`Stroke engine "${inputs.engineId}" changed its solver during replacement.`);
    }
    setup.began = true;
    initialBegin ??= Object.freeze(args);
    return renderer.begin(...initialBegin);
  }
}

/** Owns the brush data independently of the transport command and engine. */
export function snapshotStrokeBrush(brush: Brush): Readonly<Brush> {
  return freezePlainData(structuredClone(brush));
}

function tipResourceId(settings: unknown) {
  if (typeof settings !== 'object' || settings === null || !('tip' in settings)) {
    return undefined;
  }
  const { tip } = settings;
  if (typeof tip === 'object' && tip !== null && 'id' in tip && typeof tip.id === 'string' && tip.id.length > 0) {
    return tip.id;
  }
}
