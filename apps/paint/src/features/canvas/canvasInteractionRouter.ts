import type { CanvasInput } from './PaintCanvas';

/**
 * Combines named canvas contact routes into a single `attachInput` action.
 *
 * On pointer contact (`enabled`), routes are tested in declaration order and the first route whose `action.enabled`
 * returns `true` claims the gesture. Subsequent `run`, `move`, and `end` calls (including cancellation) stay bound to
 * that route for the entire gesture, even if its `enabled` predicate or a higher-priority route changes mid-gesture.
 * When no route matches, `enabled` returns `false` and `attachInput` falls through to selection, touch navigation, or
 * stroke drawing.
 */
export function createCanvasInteractionRouter<Id extends string = string>(
  routes: readonly CanvasInteractionRoute<Id>[]
): CanvasInteractionRouter<Id> {
  const ordered = [...routes];
  /** The route chosen during `enabled` and waiting for the immediate `run` call. */
  let pending: CanvasInteractionRoute<Id> | undefined;
  /** The route that owns the pointer gesture in progress. */
  let active: CanvasInteractionRoute<Id> | undefined;

  return {
    routes: ordered,
    activeRoute: () => active?.id,
    enabled(event) {
      pending = ordered.find((route) => route.action.enabled(event));
      return pending !== undefined;
    },
    run(point, contact) {
      active = pending;
      pending = undefined;
      active?.action.run(point, contact);
    },
    move(point, contact) {
      active?.action.move?.(point, contact);
    },
    end(cancelled) {
      const ended = active;
      active = undefined;
      ended?.action.end?.(cancelled);
    }
  };
}

/** A single canvas contact handler compatible with `attachInput`. */
export type CanvasAction = NonNullable<CanvasInput['canvasAction']>;

/**
 * One named entry in a {@link createCanvasInteractionRouter} priority table.
 *
 * Earlier entries take precedence over later ones on contact. Document why a route sits ahead of its neighbors in
 * `priority` (or in the route table's JSDoc) so ordering conflicts stay explicit.
 */
export type CanvasInteractionRoute<Id extends string = string> = {
  /** Stable identifier for the route, exposed by `activeRoute` and diagnostics. */
  readonly id: Id;
  /** Short statement of the priority rule placing this route relative to others. */
  readonly priority?: string;
  /** Contact handler invoked when this route claims a pointer gesture. */
  readonly action: CanvasAction;
};

/**
 * Declarative canvas contact router usable directly as `CanvasInput['canvasAction']`, with read-only inspection of its
 * priority-ordered routes and the route owning the current gesture.
 */
export type CanvasInteractionRouter<Id extends string = string> = CanvasAction & {
  /** Routes in descending priority order. */
  readonly routes: readonly CanvasInteractionRoute<Id>[];
  /** Id of the route currently holding a gesture, or `undefined` when idle. */
  activeRoute: () => Id | undefined;
};
