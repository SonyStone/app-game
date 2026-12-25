import type { Point } from '@app-game/paint-core/camera';
import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import type { EditReceipt, PaintCommand } from '@app-game/paint-core/protocol';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, getOwner, isDisposed, onCleanup } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import type { PaintError } from '../../shared/errors';
import { applyAffine, boxAffine, type Affine } from './affine';
import { applyProjective, fromAffine, rectToQuad, type Projective } from './projective';
import { transformEdit, type TransformBounds, type TransformCommand } from './transformEdit';
import {
  flipWarp,
  moveWarp,
  regridWarp,
  warpCenter,
  warpDocumentPoint,
  warpFromMatrix,
  warpFromQuad,
  type Warp
} from './warp';

/**
 * Controls one `transformEdit` preview over the selected pixels or the whole active layer. The box updates at once,
 * while the worker applies the latest placement with at most one update in flight. Apply commits one undo step and
 * Cancel discards the preview. Stamp leaves a copy of the pixels where they are, as an undo step of its own, and the box
 * goes on with them. Must be created within a Solid owner. Late replies are dropped after disposal.
 */
export function createTransform(options: {
  /** Runs an edit and binds its preview before a following receipt can arrive. */
  run: (command: Extract<PaintCommand, { type: 'edit' }>, onPreviewAccepted?: (opId: number) => void) =>
    Promise<Result<unknown, PaintError> & { previewOpId?: number; settlement?: OperationSettlement }>;
  /** Makes queued Apply and Cancel requests visible to the session's edit gate. */
  trackFinish?: <T>(pending: Promise<T>) => Promise<T>;
  /** Whether a transform can start: the engine accepts edits and no stroke or other edit runs. */
  canStart: () => boolean;
  /** Observes worker-side completion of previews, including rollbacks at the same revision. */
  onReceipt: (listener: (receipt: EditReceipt) => void) => () => void;
  /** Identifies the engine instance, since preview IDs are scoped to an engine. */
  engineSession: () => object;
  onError: (error: PaintError) => void;
  /** CSS pixels a document pixel takes on the screen, telling taps from drags. Default 1. */
  scale?: () => number;
  /** Applies the transform for a tap beside its box; the session's command by default leads to `end`. */
  confirm?: () => void;
}) {
  const owner = getOwner()!;
  const view = createTransactionalStore<{
    bounds: TransformBounds | undefined;
    box: BoxState;
    starting: boolean;
    settings: TransformSettings;
  }>({
    bounds: undefined,
    box: initialBox,
    starting: false,
    settings: { proportional: true, interpolation: 'smooth', perspective: true }
  }, { shallow: true });
  const bounds = () => read('bounds');
  const box = () => read('box');
  const settings = () => read('settings');
  const matrix = createMemo(() => transformMatrix(bounds(), box()));
  const scale = () => options.scale?.() ?? 1;
  /** Commands in sending order; each starts after the previous one's reply. */
  let chain: Promise<unknown> = Promise.resolve();
  /** The preview being opened, displayed, or finished. */
  let running: Preview | undefined;
  /** A pen or mouse contact on the canvas beside the box. Its drag moves a warp whole; a tap applies the transform. */
  let outside: { warped?: BoxState & { warp: Warp }; start: Point; tap: boolean } | undefined;
  /** The latest placement waiting in `chain`; later changes replace it instead of queueing more updates. */
  let queued: { placement: { matrix: Projective; warp: Warp | undefined } } | undefined;

  createEffect(options.engineSession, (engine) => {
    if (running && running.engine !== engine) {
      close(running);
    }
  });
  const unsubscribe = options.onReceipt((receipt) => {
    if (running && owns(running) && receipt.kind === 'edit' && receipt.status !== 'rejected' &&
        receipt.opId === running.opId) {
      close(running);
    }
  });
  onCleanup(unsubscribe);

  return {
    /** A transform session is open. */
    active: () => bounds() !== undefined,
    /** The engine is opening the preview and the box is still hidden. */
    starting: () => read('starting'),
    /** Whether the modal gate should treat Transform as open, including a begin in the current turn. */
    modalActive: () => view.peek((s) => s.starting || s.bounds !== undefined),
    /** Bounds of the pixels as the transform began, in document pixels. */
    bounds,
    /** The current transform from those bounds to where the pixels go. */
    matrix,
    box,
    /** How corner handles scale and how pixels are resampled. */
    settings,
    /** Changes the settings; a new interpolation or perspective redraws the pixels. */
    setSettings(patch: Partial<TransformSettings>) {
      view.transact((s) => { s.settings = { ...s.settings, ...patch }; });
      if (patch.interpolation !== undefined || patch.perspective !== undefined) {
        change(box());
      }
    },
    start,
    setBox: change,
    /** Mirrors the pixels horizontally or vertically within the box. */
    flip(axis: 'x' | 'y') {
      const current = box();
      if (current.warp) {
        change({ ...current, warp: flipWarp(current.warp, axis) });
        return;
      }

      if (current.corners) {
        const [a, b, c, d] = current.corners;
        change({ ...current, corners: axis === 'x' ? [b, a, d, c] : [d, c, b, a] });
        return;
      }

      change({ ...current, scale: { ...current.scale, [axis]: -current.scale[axis] } });
    },
    /** Turns the box by a quarter turn clockwise. */
    rotate() {
      const { box: current, bounds } = view.peek((s) => s);
      if (current.warp) {
        change({ ...current, warp: moveWarp(current.warp, { x: 0, y: 0 }, Math.PI / 2, warpCenter(current.warp)) });
        return;
      }

      if (current.corners && bounds) {
        const center = applyProjective(transformMatrix(bounds, current), {
          x: (bounds.left + bounds.right) / 2,
          y: (bounds.top + bounds.bottom) / 2
        });
        const turn = ({ x, y }: Point): Point => ({ x: center.x - (y - center.y), y: center.y + (x - center.x) });
        change({ ...current, corners: current.corners.map(turn) as unknown as Quad });
        return;
      }

      change({ ...current, angle: current.angle + Math.PI / 2 });
    },
    /**
     * Distorts the box by its corners, which then move on their own, in perspective; turned off, the box returns to
     * its shape from before the distortion. Replaces a warp, keeping the corners from before it.
     */
    distort(on: boolean) {
      // Distorting replaces a warp.
      const { box: { warp, ...current }, bounds } = view.peek((s) => s);
      if (!bounds || (on === !!current.corners && !warp)) {
        return;
      }

      if (!on || current.corners) {
        const { corners: _corners, ...box } = current;
        change(on ? current : box);
        return;
      }

      const matrix = boxMatrix(bounds, current);
      const corners = [
        { x: bounds.left, y: bounds.top },
        { x: bounds.right, y: bounds.top },
        { x: bounds.right, y: bounds.bottom },
        { x: bounds.left, y: bounds.bottom }
      ].map((corner) => applyAffine(matrix, corner));
      change({ ...current, corners: corners as unknown as Quad });
    },
    /**
     * Warps the pixels by a grid of 16 points, which start where the box places the pixels and then bend it; turned
     * off, the box returns to its shape from before the warp. Replaces distorting.
     */
    warp(on: boolean) {
      const { box: current, bounds, settings } = view.peek((s) => s);
      if (!bounds || on === !!current.warp) {
        return;
      }

      if (!on) {
        const { warp: _warp, ...box } = current;
        change(box);
        return;
      }

      // A bilinear distortion is already a warp; anything else starts from where the box puts the pixels.
      const warp = boxWarp(current, settings) ?? warpFromMatrix(bounds, transformMatrix(bounds, current));
      change({ ...current, warp });
    },
    /** Puts the warp on a grid of `cells` × `cells` patches, keeping its shape; see `regridWarp`. */
    warpGrid(cells: number) {
      const current = box();
      if (current.warp) {
        change({ ...current, warp: regridWarp(current.warp, cells) });
      }
    },
    /** Returns the box to the original placement, keeping the session. */
    reset() {
      change(initialBox);
    },
    /**
     * Leaves the pixels where the box has them now and goes on with a copy: the first stamp leaves the layer's own, each
     * later placement becomes a new layer above. Cancel then drops only the copy in hand.
     */
    stamp,
    end: (requestId?: string) => finish('end', requestId),
    cancel: () => finish('cancel'),
    /** Cancels the transform and returns the engine reply to the operation dispatcher. */
    cancelAndWait: (requestId?: string) => finish('cancel', requestId),
    /**
     * Canvas contact handler: while transforming, pen and mouse contacts on the canvas neither draw nor select. A tap
     * well off the box applies the transform, as in Photoshop; one near its edge may have missed a handle and does
     * nothing. A drag off a warp moves it whole, as dragging inside it bends it.
     */
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'pointerType'>) =>
        running !== undefined && !running.finishing && event.pointerType !== 'touch',
      run(point: Point) {
        const { box: current, bounds } = view.peek((s) => s);
        outside = {
          warped: current.warp ? { ...current, warp: current.warp } : undefined,
          start: point,
          tap: !!bounds && distanceFromBox(bounds, current, point) * scale() > handleReach
        };
      },
      move(point: Point) {
        if (!outside) {
          return;
        }

        const { start, warped } = outside;
        const delta = { x: point.x - start.x, y: point.y - start.y };
        outside.tap &&= Math.hypot(delta.x, delta.y) * scale() < tapSlop;
        if (warped && !outside.tap) {
          change({ ...warped, warp: moveWarp(warped.warp, delta) });
        }
      },
      end(cancelled?: boolean) {
        const tapped = outside?.tap && !cancelled;
        outside = undefined;
        if (tapped) {
          (options.confirm ?? (() => void finish('end')))();
        }
      }
    }
  };

  /** Reads a single shallow field, including staged changes in event handlers. */
  function read<K extends keyof typeof view.state>(key: K) {
    return view.read((s) => s[key]);
  }

  /** Starts a session over the selection, or the whole active layer; reports why it cannot start. */
  function start(requestId?: string) {
    if (running || !options.canStart()) {
      return;
    }

    const current: Preview = { engine: options.engineSession() };
    running = current;
    view.transact((s) => { s.starting = true; });
    const opening = begin(current, requestId);
    chain = opening.catch(() => {});
    return opening;
  }

  async function begin(current: Preview, requestId?: string) {
    try {
      const begun = await send({ phase: 'begin' }, requestId, undefined, (opId) => {
        if (owns(current)) {
          current.opId = opId;
        }
      });
      if (!owns(current)) {
        return;
      }

      if (begun.isErr()) {
        close(current);
        options.onError(begun.error);
        return begun;
      }

      if (begun.previewOpId === undefined) {
        close(current);
        return;
      }

      current.opId = begun.previewOpId;
      view.transact((s) => {
        s.starting = false;
        if (!current.finishing) {
          s.box = initialBox;
          s.bounds = (begun.value as { bounds: TransformBounds }).bounds;
        }
      });

      return begun;
    } catch (error) {
      close(current);
      throw error;
    }
  }

  /** Replaces the box: offset, scale and angle about the center of the bounds; the pixels follow. */
  function change(next: BoxState) {
    const preview = running;
    if (!preview || !owns(preview)) {
      return;
    }

    const placement = view.transact((s) => {
      if (!s.bounds) {
        return;
      }

      s.box = next;
      return { matrix: transformMatrix(s.bounds, next), warp: boxWarp(next, s.settings) };
    });
    if (!placement) {
      return;
    }

    if (queued) {
      queued.placement = placement;
    } else {
      const waiting = { placement };
      queued = waiting;
      chain = chain.then(async () => {
        if (!owns(preview)) {
          return;
        }

        const latest = waiting.placement;
        if (queued === waiting) {
          queued = undefined;
        }

        const updated = await send({
          phase: 'update',
          matrix: [...latest.matrix],
          ...(latest.warp ? { warp: [...latest.warp] } : {}),
          interpolation: settings().interpolation
        }, undefined, preview.opId);
        if (updated.isErr() && owns(preview)) {
          options.onError(updated.error);
        }
      }).catch(() => {});
    }
  }

  /** Stamps in turn with the updates: those sent before it place the stamp, those after it move the copy. */
  async function stamp(requestId?: string) {
    const preview = running;
    if (!preview || preview.finishing || !owns(preview)) {
      return;
    }

    queued = undefined;
    // The commit replaces the preview by a successor, whose ID comes before the receipt of the one it replaces.
    const bind = (opId: number) => {
      if (owns(preview)) {
        preview.opId = opId;
      }
    };
    const stamping = chain.then(() => (owns(preview) ? send({ phase: 'stamp' }, requestId, preview.opId, bind) : undefined));
    chain = stamping.catch(() => {});
    const stamped = await stamping;
    if (stamped?.isErr() && owns(preview)) {
      options.onError(stamped.error);
    }

    return stamped;
  }

  /** Hides the box immediately and waits for begin and queued updates before finishing the preview. */
  async function finish(phase: 'end' | 'cancel', requestId?: string) {
    const current = running;
    if (!current || current.finishing || !owns(current)) {
      return;
    }

    current.finishing = true;
    hideBox();
    const finishing = chain.then(() => {
      if (!owns(current) || current.opId === undefined) {
        return;
      }

      close(current);
      return send({ phase }, requestId, current.opId);
    });
    options.trackFinish?.(finishing);
    const finished = await finishing;
    if (!isDisposed(owner) && current.engine === options.engineSession() && finished?.isErr()) {
      options.onError(finished.error);
    }

    return finished;
  }

  function owns(preview: Preview) {
    return running === preview && !isDisposed(owner) && preview.engine === options.engineSession();
  }

  /** Drops only this preview and any queued updates for it. */
  function close(preview: Preview) {
    if (running !== preview) {
      return;
    }

    running = undefined;
    outside = undefined;
    queued = undefined;
    hideBox();
  }

  function hideBox() {
    view.transact((s) => {
      s.starting = false;
      s.bounds = undefined;
    });
  }

  function send(
    command: TransformCommand, requestId?: string, previewOpId?: number, onPreviewAccepted?: (opId: number) => void
  ) {
    return options.run({
      ...transformEdit.command(command),
      ...(requestId === undefined ? {} : { requestId }),
      ...(previewOpId === undefined ? {} : { previewOpId })
    }, onPreviewAccepted);
  }
}

/** The transform state used by the editor. */
export type Transform = ReturnType<typeof createTransform>;

/**
 * Transform settings: corner handles keep the proportions (Shift does the opposite), `pixels` resamples with the
 * nearest pixel for pixel art instead of smoothly, and a distorted box foreshortens in `perspective` or else
 * stretches bilinearly between its corners.
 */
export type TransformSettings = { proportional: boolean; interpolation: 'smooth' | 'pixels'; perspective: boolean };

/**
 * Box edits about a pivot, a point of the original pixels that is the center of the bounds unless `pivot` sets it:
 * scale (negative flips), clockwise angle in radians, then offset. A
 * distorted box sets `corners`, where the bounds' corners go (top-left, top-right, bottom-right, bottom-left), which
 * then replace the other edits; they stay as they were, for when the distortion is turned off. A warped box sets
 * `warp`, which replaces both.
 */
export type BoxState = { offset: Point; scale: Point; angle: number; corners?: Quad; pivot?: Point; warp?: Warp };

/** Four corners, clockwise from the top-left, of a convex quad. */
export type Quad = readonly [Point, Point, Point, Point];

/** The least distance from `point` to the outline of what `box` makes of `bounds`, in document pixels. */
function distanceFromBox(bounds: TransformBounds, box: BoxState, point: Point) {
  const place = boxPlacement(bounds, box, { perspective: true });
  const { left, top, right, bottom } = bounds;
  const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  // Sides of a warp bend, so they are measured in short pieces.
  const outline = corners.flatMap((from, side) => {
    const to = corners[(side + 1) % 4]!;
    return Array.from({ length: outlineSteps }, (_, step) =>
      place({ x: from.x + ((to.x - from.x) * step) / outlineSteps, y: from.y + ((to.y - from.y) * step) / outlineSteps })
    );
  });
  return Math.min(
    ...outline.map((from, index) => {
      const to = outline[(index + 1) % outline.length]!;
      const along = { x: to.x - from.x, y: to.y - from.y };
      const length = along.x ** 2 + along.y ** 2;
      const at = length ? Math.min(1, Math.max(0, ((point.x - from.x) * along.x + (point.y - from.y) * along.y) / length)) : 0;
      return Math.hypot(point.x - from.x - along.x * at, point.y - from.y - along.y * at);
    })
  );
}

const outlineSteps = 12;

/** CSS pixels around the box where a press may have meant a handle; the one that turns the box is the farthest out. */
const handleReach = 44;

/** CSS pixels a pen may slip within a tap. */
const tapSlop = 8;

/** Identity captured by queued work, scoped to the engine that opened the preview. */
type Preview = { engine: object; opId?: number; finishing?: boolean };

const initialBox: BoxState = { offset: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, angle: 0 };

/**
 * Where `box` takes the pixels of `bounds`: to its corners in perspective when distorted, otherwise as `boxMatrix`.
 * Ignores a warp, which the pixels follow instead.
 */
export function transformMatrix(bounds: TransformBounds | undefined, box: BoxState): Projective {
  return bounds && box.corners ? rectToQuad(bounds, box.corners) : fromAffine(boxMatrix(bounds, box));
}

/** The warp the pixels follow: the box's own, or the bilinear one of a distorted box without perspective. */
export function boxWarp(box: BoxState, settings: Pick<TransformSettings, 'perspective'>): Warp | undefined {
  return box.warp ?? (box.corners && !settings.perspective ? warpFromQuad(box.corners) : undefined);
}

/** Where `box` puts a document point of `bounds`, through its warp or its matrix. */
export function boxPlacement(
  bounds: TransformBounds,
  box: BoxState,
  settings: Pick<TransformSettings, 'perspective'>
): (point: Point) => Point {
  const warp = boxWarp(box, settings);
  if (warp) {
    return (point) => warpDocumentPoint(bounds, warp, point);
  }

  const matrix = transformMatrix(bounds, box);
  return (point) => applyProjective(matrix, point);
}

/** The affine transform of `box` about the center of `bounds`, ignoring `corners`. */
export function boxMatrix(bounds: TransformBounds | undefined, box: BoxState): Affine {
  return boxAffine({ ...box, pivot: boxPivot(bounds, box) });
}

/** The point of the original pixels that the box scales and turns about: `box.pivot`, or the bounds' center. */
export function boxPivot(bounds: TransformBounds | undefined, box: BoxState): Point {
  return (
    box.pivot ??
    (bounds ? { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 } : { x: 0, y: 0 })
  );
}
