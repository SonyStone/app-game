import { createMemo, For } from 'solid-js';
import { PanelHeader } from '../../shared/ui/PanelHeader';
import { SettingsRow, SettingsRows } from '../../shared/ui/SettingsList';
import { type Board, type StretchResolver } from './board';
import { useGrid } from './grid';
import styles from './LegoStudio.module.css';
import { visiblePanels } from './windows';
import type { WorkspaceControls, WorkspaceId } from './workspaces';

/** Scale live board geometry to the preview, including floating plates and excluding transient folders. */
export function WorkspacePreview(props: {
  board: Board;
  view: { width: number; height: number };
  stretch: StretchResolver;
}) {
  const grid = useGrid();
  const size = () => (props.view.width > 0 && props.view.height > 0 ? props.view : fallbackView);
  const panels = createMemo(() =>
    visiblePanels(grid.pitch(), props.board, undefined, false, size(), props.stretch)
  );

  return (
    <svg
      class={styles.workspacePreview}
      viewBox={`0 0 ${size().width} ${size().height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <rect class={styles.workspacePaper} width={size().width} height={size().height} />
      <For each={panels()}>
        {(entry) => (
          <g>
            <For each={entry.frame.regions}>
              {(rect) => (
                <rect
                  class={styles.workspacePlate}
                  x={rect.left}
                  y={rect.top}
                  width={rect.width}
                  height={rect.height}
                  rx={grid.cell() / 3}
                />
              )}
            </For>
            <For each={[...entry.frame.tiles.values()]}>
              {(part) => (
                <rect
                  class={styles.workspaceTile}
                  x={part.left}
                  y={part.top}
                  width={part.width}
                  height={part.height}
                  rx={grid.cell() / 5}
                />
              )}
            </For>
          </g>
        )}
      </For>
    </svg>
  );
}

/** The view a preview assumes while the real one has no size yet, as before the first layout: a landscape tablet. */
const fallbackView = { width: 1646, height: 909 };

/**
 * The workspaces as a list to choose from, each row with its miniature, the active one marked: what the Workspace
 * part opens. Choosing one switches to it (`onSwitch`), then `onDone` closes the list.
 */
export function WorkspaceMenu(props: {
  workspaces: WorkspaceControls | undefined;
  onSwitch: (id: WorkspaceId) => void;
  onDone: () => void;
}) {
  return (
    <>
      <PanelHeader title="Workspaces" onClose={props.onDone} />
      <SettingsRows class={styles.workspaceMenu} role="listbox" label="Workspaces">
        <For each={props.workspaces?.list() ?? []}>
          {(workspace) => (
            <SettingsRow
              id={workspace.id}
              role="option"
              label={workspace.name}
              trailing={props.workspaces?.edited(workspace.id) && workspace.id !== 'custom' ? 'Edited' : undefined}
              selected={props.workspaces?.active() === workspace.id}
              tile={
                <WorkspacePreview
                  board={props.workspaces!.boardOf(workspace.id)}
                  view={props.workspaces!.view()}
                  stretch={props.workspaces!.stretch}
                />
              }
              onSelect={() => {
                props.onSwitch(workspace.id);
                props.onDone();
              }}
            />
          )}
        </For>
      </SettingsRows>
    </>
  );
}
