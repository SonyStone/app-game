import { documentOperations } from '@app-game/paint-core/operations/document';
import { createSignal, Show, untrack } from 'solid-js';
import { FolderAccessNotice } from '../drawing-folder';
import { FreshTabNotice } from '../fresh-tab';
import { HiddenLayerNotice } from '../hidden-layer';
import { OutsideSelectionNotice } from '../selection';
import { MissingTilesNotice, StorageLockNotice } from '../storage-lock';
import type { PaintSession } from './createPaintSession';
import { ErrorNotice } from './ErrorNotice';

/**
 * Notices every variant must show, because the drawing cannot be used or saved correctly without the user's answer:
 * drawing folder access, painting on a hidden layer, lost tiles, the pen hover lost in this tab, the drawing open in
 * another tab, and failures.
 * Place it over the canvas, inside the variant's UI layer.
 */
export function SessionNotices(props: { session: PaintSession }) {
  const session = untrack(() => props.session);
  const { engine, drawingFolder, hiddenLayer } = session.document;
  const { selectionGuard } = session.canvas;
  const { freshTab, size, setError } = session.host;
  const { operators } = session.commands;
  /** The count of lost tiles the user last closed the notice at. */
  const [missingSeen, setMissingSeen] = createSignal(0);

  return (
    <>
      <Show when={drawingFolder.status()?.access === 'prompt' ? drawingFolder.status() : undefined}>
        {(status) => (
          <FolderAccessNotice name={status().name} size={size()}
            onAllow={() => void operators.dispatch(documentOperations.folder.id, { action: 'allow' })}
          />
        )}
      </Show>
      <Show when={hiddenLayer.notice()}>
        {(notice) => (
          <HiddenLayerNotice
            name={notice().name}
            folder={notice().folder}
            hiddenFolder={notice().hiddenFolder?.name}
            size={size()}
            onShow={() => {
              const id = notice().hiddenFolder?.id ?? notice().id;
              void operators.dispatch(documentOperations.layer.id, { type: 'update', id, patch: { visible: true } });
              hiddenLayer.dismiss();
            }}
            onDismiss={hiddenLayer.dismiss}
          />
        )}
      </Show>
      <Show when={!hiddenLayer.notice() && selectionGuard.notice()}>
        <OutsideSelectionNotice
          size={size()}
          onDeselect={() => {
            void operators.dispatch('selection.deselect', undefined, { source: 'session' });
            selectionGuard.dismiss();
          }}
          onDismiss={selectionGuard.dismiss}
        />
      </Show>
      <Show when={engine.missingTiles() !== missingSeen() && engine.missingTiles()}>
        {(count) => <MissingTilesNotice count={count()} size={size()} onDismiss={() => setMissingSeen(count())} />}
      </Show>
      <Show when={freshTab.offered()}>
        <FreshTabNotice
          size={size()}
          hand={props.session.host.palmSettings.settings().hand}
          blocked={freshTab.blocked()}
          onMove={freshTab.move}
          onDismiss={freshTab.dismiss}
        />
      </Show>
      <Show when={engine.storageLock()}>
        {(state) => <StorageLockNotice state={state()} onTakeOver={props.session.document.takeOverDrawing} />}
      </Show>
      <Show when={props.session.host.error()}>
        {(current) => (
          <ErrorNotice
            error={current()}
            onRestore={props.session.host.restoreRenderer}
            onRestart={props.session.document.retryDrawing}
            onDismiss={() => setError(undefined)}
          />
        )}
      </Show>
    </>
  );
}
