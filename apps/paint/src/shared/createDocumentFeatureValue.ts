import type { PaintCommand } from '@app-game/paint-core/protocol';
import type { Accessor } from 'solid-js';
import { createTransactionalStore } from './createTransactionalStore';

type FeatureData = Readonly<Record<string, unknown>>;

/** Sends a feature edit and optionally reports when the engine has published its outcome. */
export type SendFeature = (command: Extract<PaintCommand, { type: 'feature' }>) => Promise<unknown> | void;

/** Reads document feature data, with a same-turn draft while a local command is awaiting its engine reply. */
export function createDocumentFeatureValue<T>(
  features: Accessor<FeatureData | undefined>,
  feature: {
    read: (features: FeatureData | undefined) => T | undefined;
    command: (data: T) => Extract<PaintCommand, { type: 'feature' }> & { command: T };
  },
  initial: T
) {
  type Draft = { value: T; until: { source: FeatureData | undefined } | undefined };
  const draft = createTransactionalStore<{ edit: Draft | undefined }>({ edit: undefined }, { shallow: true });

  function value() {
    const source = features();
    const edit = draft.read((s) => s.edit);
    return edit && (!edit.until || edit.until.source === source) ? edit.value : feature.read(source) ?? initial;
  }

  function write(data: T, send: SendFeature) {
    const command = feature.command(data);
    const source = features();
    const settled = send(command);
    // Standalone controllers with a synchronous sender retain the edit until a new document is supplied.
    const edit: Draft = { value: command.command, until: settled ? undefined : { source } };
    draft.transact((s) => { s.edit = edit; });
    if (settled) {
      void settled.then(clear, clear);
    }

    function clear() {
      draft.transact((s) => {
        if (s.edit === edit) {
          s.edit = undefined;
        }
      });
    }
  }

  return { value, write };
}
