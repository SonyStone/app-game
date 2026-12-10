import { documentOperations } from '@app-game/paint-core/operations/document';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { latest } from 'solid-js';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import type { PaintEngine } from '../engine';
import {
  createOperatorDispatcher, createOperatorRegistry, createPaintOperators, createPaintShortcuts,
  type OperatorDispatcher, type PaintOperatorSession
} from '../operators';
import { createPaintProperties } from '../properties';
import type { DeviceGuards } from './createDeviceGuards';
import type { EditGate } from './createEditGate';

/** Binds the property registry, guarded operator dispatcher and variant shortcuts to one open drawing. */
export function createSessionCommands(
  context: PaintOperatorSession,
  guards: Pick<DeviceGuards, 'nativeShell' | 'setPageBack'>,
  activeModals: EditGate['active'],
  setError: (error: PaintError) => void
) {
  const properties = createPaintProperties(context, context.engine);
  const operators = createOperatorDispatcher(context, createOperatorRegistry(createPaintOperators()), {
    activeModals,
    cancelSelectionGesture: context.selection.cancel,
    onError: (cause) => setError(engineError('failed', errorMessage(cause), cause))
  });
  operators.observe(({ id, source, outcome }) => {
    if (id === documentOperations.import.id && outcome.status === 'rolled-back') {
      setError(engineError('failed', outcome.reason));
    }

    if (id === 'brush.importFile' && outcome.status === 'committed' &&
      isBrushImportReport(outcome.value) && outcome.value.rejected.length) {
      setError(brushError('restore', outcome.value.rejected.join('\n')));
    }

    if (source === 'part' && outcome.status === 'refused' && outcome.code === 'missing-target') {
      setError(engineError('failed', outcome.reason));
    }
  });

  return {
    properties,
    operators,
    createShortcuts,
    undo: () => operators.dispatch(documentOperations.undo.id, undefined, { source: 'session' }),
    redo: () => operators.dispatch(documentOperations.redo.id, undefined, { source: 'session' })
  };

  /** Installs shortcuts and handles browser and native Back for the calling variant. */
  function createShortcuts(variant: { closePanel: () => boolean; openMenu?: () => void }) {
    const back = () => {
      if (variant.closePanel()) {
        return true;
      }

      variant.openMenu?.();
      return variant.openMenu !== undefined;
    };
    guards.nativeShell.onBack(back);
    guards.setPageBack(back);
    createPaintShortcuts({ closePanel: variant.closePanel, operators });
  }
}

/** Runs a two- or three-finger history command after the modal gate admits it. */
export function createTouchHistory(
  engine: Pick<PaintEngine, 'state'>,
  editGate: Pick<EditGate, 'canTapHistory'>,
  operators: OperatorDispatcher<PaintOperatorSession>
) {
  const canTouchHistory = (fingers: number) => {
    const state = latest(engine.state);
    return (fingers === 2 && editGate.canTapHistory(2, state.canUndo)) ||
      (fingers === 3 && editGate.canTapHistory(3, state.canRedo));
  };
  const touchHistory = (fingers: number, onCommitted?: () => void) => {
    if (!canTouchHistory(fingers)) {
      return false;
    }

    const operator = fingers === 2 ? documentOperations.undo.id : documentOperations.redo.id;
    void Promise.resolve(operators.dispatch(operator, undefined, { source: 'touch' })).then((outcome) => {
      if (outcome.status === 'committed') {
        onCommitted?.();
      }
    });
    return true;
  };
  return { touchHistory, canTouchHistory };
}

function isBrushImportReport(value: unknown): value is { rejected: string[] } {
  return typeof value === 'object' && value !== null && 'rejected' in value &&
    Array.isArray(value.rejected) && value.rejected.every((message) => typeof message === 'string');
}
