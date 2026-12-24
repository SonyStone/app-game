import { documentOperations } from '@app-game/paint-core/operations/document';
import type { JSX } from '@solidjs/web';
import { createSignal, Show, untrack } from 'solid-js';
import { FolderAccessNotice } from '../drawing-folder';
import { FreshTabNotice } from '../fresh-tab';
import { HiddenLayerNotice } from '../hidden-layer';
import { OutsideSelectionNotice } from '../selection';
import { PsdOpenedNotice } from '../psd';
import { MissingTilesNotice, StorageLockNotice } from '../storage-lock';
import type { PaintSession } from './createPaintSession';
import { ErrorNotice } from './ErrorNotice';
import styles from './SessionNotices.module.css';

/**
 * Notices every variant must show, because the drawing cannot be used or saved correctly without the user's answer:
 * drawing folder access, painting on a hidden layer, lost tiles, what opening a Photoshop document changed, the pen hover lost in this tab, the drawing open in
 * another tab, and failures.
 * Place it over the canvas, inside the variant's UI layer.
 */
export function SessionNotices(props: {
  session: PaintSession;
  /** Tool guidance follows the same layout as session messages. */
  children?: JSX.Element;
  /** Horizontal canvas space between the docked panels. */
  area?: { left: number; width: number };
  /** The host reserves the measured stack height when placing toolbars. */
  ref?: (element: HTMLDivElement) => void;
}) {
  const session = untrack(() => props.session);
  const { engine, drawingFolder, hiddenLayer } = session.document;
  const { selectionGuard } = session.canvas;
  const { freshTab, setError } = session.host;
  const { operators } = session.commands;
  /** The count of lost tiles the user last closed the notice at. */
  const [missingSeen, setMissingSeen] = createSignal(0);

  /** The opened document whose notice the user closed. */
  const [psdSeen, setPsdSeen] = createSignal<object>();
  const psdOpened = () => {
    const opened = engine.restored()?.psdOpened;
    return opened !== psdSeen() ? opened : undefined;
  };

  return (
    <>
      <div
        ref={props.ref}
        class={styles.stack}
        style={{ left: `${props.area?.left ?? 0}px`, width: props.area ? `${props.area.width}px` : '100%' }}
      >
        {props.children}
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
        <Show when={drawingFolder.status()?.access === 'prompt' ? drawingFolder.status() : undefined}>
          {(status) => (
            <FolderAccessNotice
              name={status().name}
              onAllow={() => void operators.dispatch(documentOperations.folder.id, { action: 'allow' })}
            />
          )}
        </Show>
        <Show when={hiddenLayer.notice()}>
          {(notice) => (
            <HiddenLayerNotice
              name={notice().name}
              folder={notice().folder}
              adjustment={notice().adjustment}
              hiddenFolder={notice().hiddenFolder?.name}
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
            onDeselect={() => {
              void operators.dispatch('selection.deselect', undefined, { source: 'session' });
              selectionGuard.dismiss();
            }}
            onDismiss={selectionGuard.dismiss}
          />
        </Show>
        <Show when={engine.missingTiles() !== missingSeen() && engine.missingTiles()}>
          {(count) => <MissingTilesNotice count={count()} onDismiss={() => setMissingSeen(count())} />}
        </Show>
        <Show when={psdOpened()}>
          {(opened) => <PsdOpenedNotice opened={opened()} onDismiss={() => setPsdSeen(opened())} />}
        </Show>
        <Show when={freshTab.offered()}>
          <FreshTabNotice
            hand={props.session.host.palmSettings.settings().hand}
            blocked={freshTab.blocked()}
            onMove={freshTab.move}
            onDismiss={freshTab.dismiss}
          />
        </Show>
      </div>
      <Show when={engine.storageLock()}>
        {(state) => <StorageLockNotice state={state()} onTakeOver={props.session.document.takeOverDrawing} />}
      </Show>
    </>
  );
}
