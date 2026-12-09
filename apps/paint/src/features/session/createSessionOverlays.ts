import { screenToWorld, type Camera, type Point, type ViewSize } from '@app-game/paint-core/camera';
import { createEffect, type Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { PaintTool } from '../brush';
import type { PaintEngine } from '../engine';
import { createLocalUndo } from '../local-undo';
import { createSelection, createSelectionView } from '../selection';
import { createTransform } from '../transform';

/**
 * Interactive modal overlay controllers backed directly by engine RPCs: selection (with polygon hover tracking and
 * selection-view synchronization), transform, and local undo (closing on revision change or engine transaction rollback).
 *
 * Built ahead of {@link createEditGate} so the edit gate receives these controllers directly without forward closures.
 * Must be created within a Solid owner.
 */
export function createSessionOverlays(options: {
  engine: Pick<PaintEngine, 'send' | 'runEdit' | 'state' | 'canEdit' | 'isDrawing' | 'transaction'>;
  camera: { camera: () => Camera; current: () => Camera };
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  tool: () => PaintTool;
  visibleArea: () => { left: number; top: number; width: number; height: number };
  onError: (error: PaintError) => void;
}) {
  const { engine, camera, size, cursor } = options;

  const selection = createSelection({
    send: engine.send,
    run: engine.runEdit,
    document: engine.state,
    ready: engine.canEdit,
    area: options.visibleArea,
    // A press this close to a polygon's first corner on screen closes it.
    closeDistance: () => 10 / camera.camera().zoom,
    onError: options.onError
  });

  // An open polygon's next edge follows the hovering pointer.
  createEffect(
    () => (selection.tool() === 'polygon' && selection.drawing() ? cursor() : undefined),
    (point) => {
      if (point) {
        selection.hover(screenToWorld(point, camera.current(), size()));
      }
    }
  );

  /** Whether a new modal edit (transform, local undo, image placement) may start now. */
  const canStartEdit = () => engine.canEdit() && !selection.isBusy() && !engine.isDrawing();

  const transform = createTransform({
    run: engine.runEdit,
    canStart: canStartEdit,
    onError: options.onError
  });

  createSelectionView({
    preview: selection.preview,
    hidden: () => transform.active(),
    ready: engine.canEdit,
    send: engine.send
  });

  const localUndo = createLocalUndo({
    active: () => options.tool() === 'local-undo',
    run: engine.runEdit,
    canStart: canStartEdit,
    revision: () => engine.state().revision,
    transaction: engine.transaction,
    onError: options.onError
  });

  return { selection, transform, localUndo, canStartEdit };
}

/** Modal overlay controllers for one session; see {@link createSessionOverlays}. */
export type SessionOverlays = ReturnType<typeof createSessionOverlays>;
