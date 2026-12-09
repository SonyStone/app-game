import type { PaintEngine } from '../engine';
import type { LocalUndo } from '../local-undo';
import { OperatorUnavailable } from '../operators';
import type { createInputRecorder } from '../recording';
import { guardEdits, type Selection } from '../selection';
import type { Transform } from '../transform';

/**
 * Coordinates document-mutating commands through the session's active modal guards and input recorder.
 *
 * Every command is recorded before guard checks. Undo during an open local-undo or transform session cancels that
 * session instead of undoing committed history. Other mutating commands are refused with {@link OperatorUnavailable}
 * while a transform is active (except view/settings/export/cancel commands) or while a selection edit is in flight.
 */
export function createEditGate(options: {
  engine: Pick<PaintEngine, 'send' | 'importFile'>;
  selection: Pick<Selection, 'isBusy' | 'cancel'>;
  transform: Pick<Transform, 'active' | 'cancel'>;
  localUndo: { open: () => boolean; cancel: LocalUndo['cancel'] };
  recorder: Pick<ReturnType<typeof createInputRecorder>, 'command'>;
}) {
  const selectionGuard = guardEdits(options.selection);

  return {
    edit,
    applyEdit,
    importFile,
    /** Undoes the latest document step, or cancels an open local-undo or transform session. */
    undo: () => edit({ type: 'undo' }),
    /** Redoes the latest undone document step. */
    redo: () => edit({ type: 'redo' })
  };

  /**
   * Sends a document or view command through session guards. Returns an {@link OperatorUnavailable} refusal when a
   * transform or in-flight selection edit blocks the command.
   */
  function edit(command: EditCommand) {
    return applyEdit(command, options.engine.send);
  }

  /**
   * Shares recording, modal cancellation, and selection busy guards between posted edits and async engine operations
   * that await a reply.
   */
  function applyEdit<Outcome>(command: EditCommand, send: (command: EditCommand) => Outcome) {
    options.recorder.command(command);
    if (options.localUndo.open() && command.type === 'undo') {
      void options.localUndo.cancel();
      return;
    }

    if (options.transform.active()) {
      if (command.type === 'undo') {
        void options.transform.cancel();
        return;
      }

      if (!allowedWhileTransforming.has(command.type)) {
        return new OperatorUnavailable('Apply or cancel the transform before making this edit.');
      }
    }

    const refusal = selectionGuard(command.type);
    return refusal ? new OperatorUnavailable(refusal) : send(command);
  }

  /**
   * Imports a drawing file through the edit gate, throwing on engine rejection so operator callers observe the error.
   */
  function importFile(file: Blob) {
    return applyEdit({ type: 'import', file }, async () => {
      const imported = await options.engine.importFile(file);
      if (imported.isErr()) {
        throw new Error(imported.error.message, { cause: imported.error });
      }
    });
  }
}

/** Commands accepted by `PaintEngine.send`. */
export type EditCommand = Parameters<PaintEngine['send']>[0];

/** The session's gated edit commands; see {@link createEditGate}. */
export type EditGate = ReturnType<typeof createEditGate>;

/** Commands that pass while a transform is in progress: view, settings, exports, and stroke cancellation. */
const allowedWhileTransforming = new Set<EditCommand['type']>([
  'view',
  'selection-view',
  'debug',
  'live-tail',
  'adaptive-quality',
  'diagnostics',
  'telemetry',
  'download',
  'png',
  'cancel'
]);
