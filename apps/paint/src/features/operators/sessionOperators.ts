import { documentOperations } from '@app-game/paint-core/operations/document';
import type { createMixerBrush } from '../brush';
import type { createPaintCamera } from '../camera';
import type { createCanvasColorPicker } from '../color';
import type { createLayerPicker } from '../layers';
import type { createLocalUndo } from '../local-undo';
import type { createQuickShape } from '../quickshape';
import type { createSelection } from '../selection';
import type { createTransform } from '../transform';
import { settleEdit } from './operatorSettlement';
import { defineDocumentOperator, type OperationHost, type AnyOperator } from './defineOperator';

/** Dependencies of the session commands, shared by editor and catalogue hosts. */
export type SessionOperatorContext = OperationHost & {
  selection: Pick<ReturnType<typeof createSelection>, 'drawing' | 'cancel' | 'finish' | 'clear'>;
  camera: { navigation: Pick<ReturnType<typeof createPaintCamera>['navigation'], 'close'> };
  mixer: Pick<ReturnType<typeof createMixerBrush>, 'cancelPick'>;
  colorPicker: Pick<ReturnType<typeof createCanvasColorPicker>, 'cancel'>;
  layerPicker: Pick<ReturnType<typeof createLayerPicker>, 'cancel'>;
  quickShape: Pick<ReturnType<typeof createQuickShape>, 'cancel'>;
  transform: Pick<ReturnType<typeof createTransform>, 'active' | 'end' | 'cancelAndWait'>;
  localUndo: Pick<ReturnType<typeof createLocalUndo>, 'open' | 'apply' | 'cancelAndWait'>;
};

/** Defines the session commands in registry order. */
export function createSessionOperators(): readonly AnyOperator<SessionOperatorContext>[] {
  const documentOperator = defineDocumentOperator<SessionOperatorContext>();

  return [
    // Session (Enter / Escape semantics)
    documentOperator({
      id: 'session.confirm',
      label: 'Confirm active edit',
      category: 'session',
      scope: 'document',
      modal: 'safe',
      description: 'Applies an open local undo, active transform, or open polygon selection.',
      run: (s, _params, requestId) => {
        if (s.localUndo.open()) {
          return settleEdit(s.localUndo.apply(requestId));
        }

        if (s.transform.active()) {
          return settleEdit(s.transform.end(requestId));
        }

        return settleEdit(s.selection.finish(requestId));
      }
    }),
    documentOperator({
      ...documentOperations.redrawStroke,
      category: 'brush',
      params: documentOperations.redrawStroke.params.optional(),
      run: (s, params, requestId) =>
        s.operate({ id: documentOperations.redrawStroke.id, params: params ?? {} }, requestId)
    }),
    documentOperator({
      id: 'session.cancel',
      label: 'Cancel active work',
      category: 'session',
      scope: 'document',
      modal: 'safe',
      description: 'Cancels QuickShape, local undo, transform, color, paint and layer picks, navigation puck, or selection.',
      run: async (s, _params, requestId) => {
        s.quickShape.cancel();
        // Escape ends a local undo session without deselecting.
        if (s.localUndo.open()) {
          return settleEdit(s.localUndo.cancelAndWait(requestId), {
            status: 'rolled-back', reason: 'Local Undo canceled.', canceledModal: true
          });
        }

        const transform = s.transform.cancelAndWait();
        s.mixer.cancelPick();
        s.colorPicker.cancel();
        s.layerPicker.cancel();
        s.camera.navigation.close();
        // Escape ends a selection gesture, and otherwise deselects.
        const drawing = s.selection.drawing();
        if (drawing) {
          s.selection.cancel();
        }

        // Keep Escape's original ordering: close the overlays and post the stroke cancellation in the same turn.
        const outline = drawing ? undefined : s.selection.clear();
        const stroke = s.operate({ id: documentOperations.cancelStroke.id }, requestId);
        const [preview, selected, canceled] = await Promise.all([transform, outline, stroke]);
        if (preview) {
          return settleEdit(preview, { status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true });
        }

        const strokeChanged = canceled.status === 'rolled-back' || canceled.status === 'committed';
        return !strokeChanged && selected ? settleEdit(selected) : canceled;
      }
    })
  ];
}
