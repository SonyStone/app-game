import { screenToWorld, type Camera, type Point, type ViewSize } from '@app-game/paint-core/camera';
import { modalEditPolicy, type ActiveModal } from '@app-game/paint-core/operations/modal';
import { createEffect, latest, type Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { PaintTool } from '../brush';
import type { PaintEngine } from '../engine';
import { createLocalUndo } from '../local-undo';
import { createSelection, createSelectionGuard, createSelectionView } from '../selection';
import { createTransform } from '../transform';
import { createModalFinishes } from './createEditGate';

/**
 * Interactive modal overlay controllers backed directly by engine RPCs: selection (with polygon hover tracking and
 * selection-view synchronization), Transform and Local Undo. Both previews close when their worker transaction ends.
 *
 * Built ahead of {@link createEditGate} so the edit gate receives these controllers directly without forward closures.
 * Must be created within a Solid owner.
 */
export function createSessionOverlays(options: {
  engine: Pick<PaintEngine, 'send' | 'runEdit' | 'state' | 'canEdit' | 'isDrawing' | 'onReceipt' | 'session'>;
  camera: { camera: () => Camera; current: () => Camera };
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  tool: () => PaintTool;
  visibleArea: () => { left: number; top: number; width: number; height: number };
  /** Applies the open transform as the session's command does, for a tap beside its box. */
  confirmTransform?: () => void;
  onError: (error: PaintError) => void;
}) {
  const { engine, camera, size, cursor } = options;
  const finishes = createModalFinishes();

  const selection = createSelection({
    run: engine.runEdit,
    document: () => latest(engine.state),
    ready: engine.canEdit,
    canChange: () => modalEditPolicy({ modal: 'selection-outline' }, activeModals()).action === 'allow',
    area: options.visibleArea,
    // A press this close to a polygon's first corner on screen closes it.
    closeDistance: () => 10 / camera.camera().zoom,
    // A stylus or pointer tap within 10 CSS px deselects cleanly instead of creating an invisible tiny selection.
    tapDistance: () => 10 / camera.camera().zoom,
    onError: options.onError
  });
  const selectionGuard = createSelectionGuard({ summary: selection.summary });

  // An open polygon's next edge follows the hovering pointer, and stays under it as the view moves.
  createEffect(
    () => {
      const point = selection.tool() === 'polygon' && selection.drawing() ? cursor() : undefined;
      return point && screenToWorld(point, camera.camera(), size());
    },
    (point) => {
      if (point) {
        selection.hover(point);
      }
    }
  );

  /** Whether a new modal edit (transform, local undo, image placement) may start now. */
  const canStartEdit = () => engine.canEdit() && !finishes.pending() &&
    modalEditPolicy({ modal: 'start-preview' }, activeModals()).action === 'allow';

  const transform = createTransform({
    run: engine.runEdit,
    trackFinish: finishes.track,
    canStart: canStartEdit,
    onReceipt: engine.onReceipt,
    engineSession: engine.session,
    onError: options.onError,
    scale: () => camera.current().zoom,
    confirm: options.confirmTransform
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
    trackFinish: finishes.track,
    canStart: canStartEdit,
    onReceipt: engine.onReceipt,
    engineSession: engine.session,
    onError: options.onError
  });

  return { selection, selectionGuard, transform, localUndo, canStartEdit, finishes, activeModals };

  /** Reads the current policy inputs, including a Transform whose begin command has yet to settle. */
  function activeModals(): ReadonlySet<ActiveModal> {
    const state = new Set<ActiveModal>();
    if (transform.modalActive()) {
      state.add('transform');
    }

    if (localUndo.isOpen()) {
      state.add('localUndo');
    }

    if (selection.isBusy()) {
      state.add('selectionEdit');
    }

    if (engine.isDrawing()) {
      state.add('stroke');
    }

    return state;
  }
}

/** Modal overlay controllers for one session; see {@link createSessionOverlays}. */
export type SessionOverlays = ReturnType<typeof createSessionOverlays>;
