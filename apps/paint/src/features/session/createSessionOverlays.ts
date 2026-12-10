import { screenToWorld, type Camera, type Point, type ViewSize } from '@app-game/paint-core/camera';
import { documentOperations } from '@app-game/paint-core/operations/document';
import { modalEditPolicy, type ActiveModal } from '@app-game/paint-core/operations/modal';
import { createEffect, latest, type Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { PaintTool } from '../brush';
import type { PaintEngine } from '../engine';
import { createLocalUndo } from '../local-undo';
import { createSelection, createSelectionView } from '../selection';
import { createTransform } from '../transform';
import { createModalFinishes } from './createEditGate';

/**
 * Interactive modal overlay controllers backed directly by engine RPCs: selection (with polygon hover tracking and
 * selection-view synchronization), transform, and local undo (closing when its engine preview ends).
 *
 * Built ahead of {@link createEditGate} so the edit gate receives these controllers directly without forward closures.
 * Must be created within a Solid owner.
 */
export function createSessionOverlays(options: {
  engine: Pick<PaintEngine, 'send' | 'operate' | 'runEdit' | 'state' | 'canEdit' | 'isDrawing' | 'onReceipt' | 'session'>;
  camera: { camera: () => Camera; current: () => Camera };
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  tool: () => PaintTool;
  visibleArea: () => { left: number; top: number; width: number; height: number };
  onError: (error: PaintError) => void;
}) {
  const { engine, camera, size, cursor } = options;
  const finishes = createModalFinishes();

  const selection = createSelection({
    send({ type, ...params }, requestId) {
      if (requestId === undefined) {
        return engine.send({ type, ...params });
      }

      return engine.operate({
        type: 'operation', requestId, operation: { id: documentOperations.selectionPixels.id, params }
      });
    },
    run: engine.runEdit,
    document: engine.state,
    ready: engine.canEdit,
    canChange: () => modalEditPolicy({ modal: 'selection-outline' }, activeModals()).action === 'allow',
    canEditPixels: () => modalEditPolicy({ modal: 'selection' }, activeModals()).action === 'allow',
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
  const canStartEdit = () => engine.canEdit() && !finishes.pending() &&
    modalEditPolicy({ modal: 'start-preview' }, activeModals()).action === 'allow';

  const transform = createTransform({
    run: engine.runEdit,
    trackFinish: finishes.track,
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
    trackFinish: finishes.track,
    canStart: canStartEdit,
    onReceipt: engine.onReceipt,
    engineSession: engine.session,
    onError: options.onError
  });

  return { selection, transform, localUndo, canStartEdit, finishes, activeModals };

  /** Projects the controllers' immediate state without creating a second owner of any interaction. */
  function activeModals(): ReadonlySet<ActiveModal> {
    const state = new Set<ActiveModal>();
    if (latest(transform.active)) {
      state.add('transform');
    }
    if (latest(localUndo.open)) {
      state.add('localUndo');
    }
    if (selection.isBusy()) {
      state.add('selectionEdit');
    }
    if (latest(engine.isDrawing)) {
      state.add('stroke');
    }
    return state;
  }
}

/** Modal overlay controllers for one session; see {@link createSessionOverlays}. */
export type SessionOverlays = ReturnType<typeof createSessionOverlays>;
