import type { Point } from '@app-game/paint-core/camera';
import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import type { PaintCommand, SelectionAction, SelectionEvent } from '@app-game/paint-core/protocol';
import {
  emptySummary,
  hitsSelection,
  type SelectionMode,
  type SelectionPreview,
  type SelectionSummary
} from '@app-game/paint-core/selectionMask';
import type { Result } from 'neverthrow';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import type { PaintError } from '../../shared/errors';
import { selectionEdit, type SelectionCommand } from './selectionEdit';

/**
 * The UI half of the selection, whose engine half is `selectionEdit`: the engine owns the selection as a coverage mask
 * and reports its summary through `receive`; this factory owns the tools that change it and the commands on its pixels.
 *
 * With a shape tool, dragging outside the selection draws a new shape: freehand (`lasso`), spanned from where the drag
 * starts (`rectangle`, `ellipse`, aligned to the document) or, with `polygon`, one corner per press, closed by pressing
 * the first corner again, a double press or `finish`. The shape combines with the selection by `mode`, or by the keys
 * held at the press: Shift adds, Alt/Option subtracts, both intersect. Dragging inside the selection without them moves
 * the outline only, as in Photoshop's marquee; the transform moves the pixels. The `wand` selects similar colors where
 * it is pressed. `preview` shows a gesture until the engine applies it.
 *
 * One selection change or pixel command runs at a time: `busy` stays true until the engine replies. Must be created
 * within a Solid owner.
 */
export function createSelection(options: {
  /** Runs a selection change and resolves when the engine has applied it; see `PaintEngine.runEdit`. */
  run: (command: Extract<PaintCommand, { type: 'edit' }>) => Promise<Result<unknown, PaintError>>;
  /** Active layer and layer revision that a pixel command applies to. */
  document: () => { activeId: string; layerRevision: number };
  ready: () => boolean;
  /** Whether the selection can change while another tool owns a preview. */
  canChange?: () => boolean;
  /** The view's bounds in document pixels, which bound what the magic wand reaches. */
  area: () => { left: number; top: number; width: number; height: number };
  /** Document pixels within which a press closes a polygon at its first corner. */
  closeDistance: () => number;
  /**
   * Maximum travel in document pixels (e.g. `10 / zoom` = 10 CSS pixels) treated as a stylus/pointer tap rather than
   * a selection drag. Taps never create tiny accidental selections and cleanly deselect an active selection in New mode.
   */
  tapDistance?: () => number;
  onError: (error: PaintError) => void;
}) {
  const view = createTransactionalStore<{
    summary: SelectionSummary;
    pending: 'outline' | 'pixels' | undefined;
    hasClipboard: boolean;
    source: string | undefined;
    tool: SelectionTool;
    mode: SelectionMode;
    wand: WandSettings;
    preview: SelectionPreview | undefined;
    drawing: boolean;
  }>({
    summary: emptySummary,
    pending: undefined,
    hasClipboard: false,
    source: undefined,
    tool: 'lasso',
    mode: 'replace',
    wand: { tolerance: 32, contiguous: true, source: 'layer', antialias: true },
    preview: undefined,
    drawing: false
  }, { shallow: true });
  const summary = () => view.read((s) => s.summary);
  const isBusy = () => view.peek((s) => s.pending !== undefined);
  /** The pointer gesture or polygon in progress. */
  let gesture:
    | { kind: 'lasso'; mode: SelectionMode; points: Point[] }
    | { kind: 'rectangle' | 'ellipse'; mode: SelectionMode; start: Point }
    | { kind: 'polygon'; mode: SelectionMode; corners: Point[]; pointer: Point; pressedAt: number }
    | { kind: 'move'; start: Point; offset: Point; maxTravel: number }
    | undefined;

  return {
    /** What the engine reports of the selection; see `SelectionSummary`. */
    summary,
    /** Whether anything is selected. */
    selected: () => summary().selected,
    /** A selection change or pixel command is waiting for the engine. */
    busy: () => view.read((s) => s.pending !== undefined),
    /** Like `busy`, including a change started earlier in the current event; for synchronous guards. */
    isBusy,
    /** A gesture is in progress, including an open polygon. */
    drawing: () => view.read((s) => s.drawing),
    /** The engine holds copied pixels that Paste can insert. */
    hasClipboard: () => view.read((s) => s.hasClipboard),
    /** Id of the layer pieces were last copied from into layers of their own; it may be gone by now. */
    source: () => view.read((s) => s.source),
    /** The tool that the next press uses. */
    tool: () => view.read((s) => s.tool),
    setTool(next: SelectionTool) {
      cancel();
      view.transact((s) => { s.tool = next; });
    },
    /** How the next shape or wand region combines with the selection, unless keys say otherwise. */
    mode: () => view.read((s) => s.mode),
    setMode(mode: SelectionMode) {
      view.transact((s) => { s.mode = mode; });
    },
    /** Magic wand settings. */
    wand: () => view.read((s) => s.wand),
    updateWand(patch: Partial<WandSettings>) {
      view.transact((s) => { s.wand = { ...s.wand, ...patch }; });
    },
    /** The gesture shown before it applies, for the outline. */
    preview: () => view.read((s) => s.preview),
    /** Runs a command on the selected pixels; see `SelectionAction`. */
    action,
    /** Selects everything, as far as the canvas reaches. */
    selectAll: (requestId?: string) => change({ op: 'all' }, requestId),
    /** Removes the selection, ending a gesture first. */
    clear(requestId: string = crypto.randomUUID()) {
      cancel();
      return change({ op: 'clear' }, requestId);
    },
    /** Selects what is not selected. */
    invert: (requestId?: string) => change({ op: 'invert' }, requestId),
    /** Softens the selection's edges by `radius` document pixels. */
    feather: (radius: number, requestId?: string) => change({ op: 'feather', radius }, requestId),
    /** Ends a gesture or open polygon without applying it. */
    cancel,
    /**
     * A press of the active tool at `point`: starts moving the selection, a shape or a polygon corner, closes the
     * polygon, or runs the magic wand.
     */
    begin(point: Point, keys: { shiftKey: boolean; altKey: boolean } = { shiftKey: false, altKey: false }) {
      if (isBusy() || !options.ready()) {
        return;
      }

      if (gesture?.kind === 'polygon') {
        corner(point);
        return;
      }

      const { tool, mode, wand, summary } = view.peek((s) => s);
      const chosen = keyMode(keys) ?? mode;
      if (tool === 'wand') {
        change({ op: 'wand', point, area: options.area(), ...wand, mode: chosen });
        return;
      }

      if (chosen === 'replace' && !keyMode(keys) && hitsSelection(summary, point)) {
        gesture = { kind: 'move', start: point, offset: { x: 0, y: 0 }, maxTravel: 0 };
        setPreview({ kind: 'offset', offset: { x: 0, y: 0 } });
      } else if (tool === 'polygon') {
        gesture = { kind: 'polygon', mode: chosen, corners: [point], pointer: point, pressedAt: performance.now() };
        showShape();
      } else if (tool === 'lasso') {
        gesture = { kind: 'lasso', mode: chosen, points: [point] };
        showShape();
      } else {
        gesture = { kind: tool, mode: chosen, start: point };
        setPreview(undefined);
      }

      view.transact((s) => { s.drawing = true; });
    },
    /** Continues the gesture to `point`: drags the outline, extends the lasso, spans the shape or places the corner. */
    move(point: Point) {
      if (!gesture) {
        return;
      }

      if (gesture.kind === 'move') {
        const travel = Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y);
        if (travel > gesture.maxTravel) {
          gesture.maxTravel = travel;
        }

        const tapSlop = options.tapDistance?.() ?? 0;
        if (gesture.maxTravel < tapSlop) {
          return;
        }

        gesture.offset = { x: Math.round(point.x - gesture.start.x), y: Math.round(point.y - gesture.start.y) };
        setPreview({ kind: 'offset', offset: gesture.offset });
        return;
      }

      if (gesture.kind === 'polygon') {
        gesture.corners[gesture.corners.length - 1] = point;
        gesture.pointer = point;
        showShape();
        return;
      }

      if (gesture.kind !== 'lasso') {
        setPreview({ kind: 'shape', points: spannedShape(gesture.kind, gesture.start, point), mode: gesture.mode });
        return;
      }

      const last = gesture.points.at(-1)!;
      if (last.x === point.x && last.y === point.y) {
        return;
      }

      // Keep a bounded path for long drags without truncating its endpoint.
      const sampled =
        gesture.points.length >= maxShapePoints - 1
          ? gesture.points.filter((_, index) => index % 2 === 0)
          : gesture.points;
      gesture.points = [...sampled, point];
      showShape();
    },
    /** The pointer hovering at `point` while a polygon is open: its next edge follows it. */
    hover(point: Point) {
      if (gesture?.kind === 'polygon') {
        gesture.pointer = point;
        showShape();
      }
    },
    /** Releases the press: applies a lasso, shape or move; a polygon stays open for its next corner. */
    end() {
      const finished = gesture;
      if (!finished || finished.kind === 'polygon') {
        return;
      }

      const shape = view.peek((s) => s.preview);
      cancel();
      if (finished.kind === 'move') {
        const tapSlop = options.tapDistance?.() ?? 0;
        if (finished.maxTravel < tapSlop) {
          // A tap inside the selection (including tiny stylus jitter) deselects rather than micro-shifting.
          if (view.peek((s) => s.summary.selected)) {
            change({ op: 'clear' });
          }
        } else if (finished.offset.x || finished.offset.y) {
          change({ op: 'translate', offset: finished.offset });
        }

        return;
      }

      apply(shape?.kind === 'shape' ? shape.points : [], finished.mode);
    },
    /** Closes the open polygon and applies it. */
    finish(requestId: string = crypto.randomUUID()) {
      const refusal = changeRefusal();
      if (refusal) {
        return refusal;
      }

      if (gesture?.kind !== 'polygon') {
        return;
      }

      const { corners, mode: chosen } = gesture;
      cancel();
      return apply(corners, chosen, requestId);
    },
    /**
     * Applies the engine's selection summary and clipboard state, after a change or a pixel command, or a reset when
     * the engine is replaced.
     */
    receive(event: SelectionEvent) {
      view.transact((s) => {
        s.summary = event.selection;
        s.hasClipboard = event.hasClipboard;
        s.source = event.source;
        if (s.pending !== 'pixels') {
          s.pending = undefined;
        }
      });
    }
  };

  function setPreview(preview: SelectionPreview | undefined) {
    view.transact((s) => { s.preview = preview; });
  }

  /** Adds a polygon corner at `point`, or closes the polygon when the press is on its first corner or a double press. */
  function corner(point: Point) {
    if (gesture?.kind !== 'polygon') {
      return;
    }

    const { corners } = gesture;
    const first = corners[0]!,
      last = corners.at(-1)!;
    const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) <= options.closeDistance();
    const double = performance.now() - gesture.pressedAt < doublePressMs && near(point, last);
    if (corners.length >= 3 && (near(point, first) || double)) {
      const chosen = gesture.mode;
      cancel();
      apply(corners, chosen);
      return;
    }

    if (corners.length < maxShapePoints) {
      corners.push(point);
    }

    gesture.pointer = point;
    gesture.pressedAt = performance.now();
    showShape();
  }

  /** Shows the gesture's shape so far: the lasso path, or the polygon's corners and the edge to the pointer. */
  function showShape() {
    if (gesture?.kind === 'lasso') {
      setPreview({ kind: 'shape', points: gesture.points, mode: gesture.mode });
    } else if (gesture?.kind === 'polygon') {
      const last = gesture.corners.at(-1)!;
      const points =
        last.x === gesture.pointer.x && last.y === gesture.pointer.y
          ? gesture.corners
          : [...gesture.corners, gesture.pointer];
      setPreview(points.length >= 3 ? { kind: 'shape', points, mode: gesture.mode } : undefined);
    }
  }

  /**
   * Applies a closed shape. One that encloses no pixel or stays within {@link options.tapDistance} (such as a stylus
   * tap with small jitter) deselects when it would replace the selection, and changes nothing otherwise.
   */
  function apply(points: readonly Point[], chosen: SelectionMode, requestId?: string) {
    const tapSlop = options.tapDistance?.() ?? 0;
    if (boundingSpan(points) >= tapSlop && enclosedArea(points) >= minimumArea) {
      return change({ op: 'shape', points: [...points], mode: chosen }, requestId);
    }

    if (chosen === 'replace' && view.peek((s) => s.summary.selected)) {
      return change({ op: 'clear' }, requestId);
    }
  }

  function changeRefusal() {
    if (!options.ready()) {
      return { status: 'refused', code: 'disabled', reason: 'The drawing engine is not ready.' } as const;
    }

    if (isBusy() || options.canChange?.() === false) {
      return { status: 'refused', code: 'modal', reason: 'Finish the current drawing edit first.' } as const;
    }
  }

  /** Sends a selection change after checking the current engine and modal state. */
  function change(command: SelectionCommand, requestId: string = crypto.randomUUID()) {
    const refusal = changeRefusal();
    if (refusal) {
      return refusal;
    }

    view.transact((s) => { s.pending = 'outline'; });
    const edit = selectionEdit.command(command);
    return options.run({ ...edit, requestId }).then((result) => {
      // A change that leaves the selection as it was still gets a selection event; a failure gets none.
      if (result.isErr()) {
        view.transact((s) => { s.pending = undefined; });
        options.onError(result.error);
      }

      return result;
    });
  }

  /**
   * Captures the selection command's target immediately before sending. Holds the busy flag until the command settles,
   * since failed pixel commands may send no selection event.
   */
  async function action(
    kind: SelectionAction,
    send: (params: Omit<Extract<PaintCommand, { type: 'selection'; layerRevision: number }>, 'type'>) => Promise<OperationSettlement>
  ): Promise<OperationSettlement> {
    if (isBusy() || gesture) {
      return { status: 'refused', code: 'modal', reason: 'Finish the current selection edit first.' };
    }

    if (!options.ready()) {
      return { status: 'refused', code: 'disabled', reason: 'The drawing engine is not ready.' };
    }

    if (kind !== 'paste' && !view.peek((s) => s.summary.selected)) {
      return { status: 'noop', reason: 'There are no selected pixels.' };
    }

    view.transact((s) => { s.pending = 'pixels'; });
    try {
      const { activeId, layerRevision } = options.document();
      return await send({ action: kind, layerId: activeId, layerRevision });
    } finally {
      view.transact((s) => { s.pending = undefined; });
    }
  }

  function cancel() {
    gesture = undefined;
    view.transact((s) => {
      s.drawing = false;
      s.preview = undefined;
    });
  }
}

/** The selection state and commands used by the editor. */
export type Selection = ReturnType<typeof createSelection>;

/**
 * How a press selects: a freehand outline, a polygon of pressed corners, a rectangle or ellipse spanned by a drag, or
 * the magic wand's similar colors.
 */
export type SelectionTool = 'lasso' | 'polygon' | 'rectangle' | 'ellipse' | 'wand';

/** Magic wand settings; see `selectionEdit`'s `wand` command. */
export type WandSettings = { tolerance: number; contiguous: boolean; source: 'layer' | 'all'; antialias: boolean };

/** The mode that keys held at a press choose, as in Photoshop: Shift adds, Alt subtracts, both intersect. */
function keyMode(keys: { shiftKey: boolean; altKey: boolean }): SelectionMode | undefined {
  if (keys.shiftKey && keys.altKey) {
    return 'intersect';
  }

  return keys.shiftKey ? 'add' : keys.altKey ? 'subtract' : undefined;
}

/**
 * The outline of a rectangle or ellipse spanned from `start` to `end`, in document pixels, axis-aligned in the
 * document. Its box is rounded to whole pixels, so a rectangle selects whole pixels, as Photoshop's marquee; an
 * ellipse has 96 points.
 */
export function spannedShape(kind: 'rectangle' | 'ellipse', start: Point, end: Point): Point[] {
  const left = Math.round(Math.min(start.x, end.x)),
    right = Math.round(Math.max(start.x, end.x)),
    top = Math.round(Math.min(start.y, end.y)),
    bottom = Math.round(Math.max(start.y, end.y));
  if (kind === 'rectangle') {
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom }
    ];
  }

  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  return Array.from({ length: ellipsePoints }, (_, index) => {
    const angle = (index / ellipsePoints) * Math.PI * 2;
    return {
      x: center.x + ((right - left) / 2) * Math.cos(angle),
      y: center.y + ((bottom - top) / 2) * Math.sin(angle)
    };
  });
}

/** Points along an ellipse's outline; enough for a smooth edge at ordinary sizes. */
const ellipsePoints = 96;

/** Most points of a shape's outline, as the engine accepts. */
const maxShapePoints = 4096;

/** A second press on the last polygon corner within this many milliseconds closes the polygon. */
const doublePressMs = 400;

/** Smallest outline area, in square document pixels, applied as a shape. */
const minimumArea = 1;

/** Larger side of the axis-aligned bounding box of `points`, in document pixels; 0 for empty arrays. */
function boundingSpan(points: readonly Point[]) {
  if (points.length === 0) {
    return 0;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) {
      minX = point.x;
    }

    if (point.x > maxX) {
      maxX = point.x;
    }

    if (point.y < minY) {
      minY = point.y;
    }

    if (point.y > maxY) {
      maxY = point.y;
    }
  }

  return Math.max(maxX - minX, maxY - minY);
}

/** Absolute area of the closed polygon through `points` (shoelace formula); 0 for fewer than three points. */
function enclosedArea(points: readonly Point[]) {
  let twice = 0;
  for (let index = 0; index < points.length; index++) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    twice += a.x * b.y - b.x * a.y;
  }

  return Math.abs(twice) / 2;
}
