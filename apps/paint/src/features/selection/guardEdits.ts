import type { PaintCommand } from '@app-game/paint-core/protocol';
import type { Selection } from './createSelection';

/**
 * Returns a reason if a pending selection change or pixel command blocks an edit. View, selection and debug commands
 * can still proceed. Opening a drawing or recovering the renderer ends any selection gesture before proceeding.
 */
export function guardEdits(selection: Pick<Selection, 'isBusy' | 'cancel'>) {
  return (type: PaintCommand['type']): string | undefined => {
    if (selection.isBusy() && !allowedWhileApplying.has(type)) {
      return 'Wait for the selection edit to finish.';
    }

    if (endsGesture.has(type)) {
      selection.cancel();
    }
  };
}

const allowedWhileApplying = new Set<PaintCommand['type']>([
  'selection',
  'selection-view',
  'view',
  'debug',
  'live-tail'
]);

const endsGesture = new Set<PaintCommand['type']>(['import', 'recover']);
