import type { PaintCommand } from '@app-game/paint-core/protocol';
import { getObserver, runWithOwner, type Accessor } from 'solid-js';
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
    const edit = getObserver() ? draft.state.edit : runWithOwner(null, () => draft.transact((s) => s.edit));
    if (edit && !edit.until) {
      return edit.value;
    }

    const source = features();
    return edit?.until && edit.until.source === source ? edit.value : feature.read(source) ?? initial;
  }

  function write(data: T, send: SendFeature) {
    const command = feature.command(data);
    const edit: Draft = { value: command.command, until: undefined };
    const previous = draft.transact((s) => {
      const previous = s.edit;
      s.edit = edit;
      return previous;
    });

    try {
      const settled = send(command);
      if (settled) {
        const clear = () => replace(undefined);
        void settled.then(clear, clear);
      } else {
        // Standalone controllers with a synchronous sender retain the edit until a new document is supplied.
        replace({ ...edit, until: { source: features() } });
      }
    } catch (error) {
      replace(previous);
      throw error;
    }

    function replace(next: Draft | undefined) {
      draft.transact((s) => {
        if (s.edit === edit) {
          s.edit = next;
        }
      });
    }
  }

  return { value, write };
}
