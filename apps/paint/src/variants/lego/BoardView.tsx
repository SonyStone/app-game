import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEffect, For, onCleanup, Show, useContext } from 'solid-js';
import type { PaintSession } from '../../features/session';
import type { Panel, Part, Point, Rect, Span } from './board';
import { BoardSelectionOverlay, DiscardCapsule, EditBar } from './boardView/BoardEditChrome';
import type { BoardViewMetrics, VisiblePanelEntry } from './boardView/boardGeometry';
import type { BoardInteractionEvent, BoardInteractionResult, Drag, SpawnState } from './boardView/boardInteraction';
import { BoardPanel } from './boardView/BoardPanel';
import { createBoardInteraction } from './boardView/createBoardInteraction';
import { DragGhost } from './boardView/DragGhost';
import { FaceBoardContext } from './GpuFace';
import type { FileCommandSet } from './FileMenu';
import type { createKits } from './kits';
import styles from './LegoStudio.module.css';
import type { Popup } from './parts/definition';
import { PartsTray, type CatalogTarget } from './PartsTray';
import { RegionBoundary } from './RegionBoundary';
import { SpawnMenu } from './SpawnMenu';
import type { BoardStore, WorkspaceControls } from './workspaces';

/**
 * The board over the drawing, always at 1:1 scale: its panels, and in edit mode the studs, the floating draggable
 * Edit bar, the modal Parts catalog, and the drags that arrange them. While editing, the drawing takes no strokes.
 *
 * Edit mode is entered from outside (File → Edit layout, or Parts & Options → Interface → Edit layout); a press on a
 * live panel or part never enters it. While editing, a compact `[ ⠿  ＋ Parts  Done ]` bar is placed via `freeSpot` so
 * it covers no existing panel and can be dragged freely by its grip.
 *
 * Opening `Parts` shows the Sidebar catalog (`PartsTray`): dragging a part or kit out slides the catalog away via
 * `data-away` to reveal the live 1:1 board with studs, and dropping it onto the board closes the catalog (cancelling
 * or dropping on the top discard capsule brings the catalog back). Dragging an existing board part onto the top red
 * "Drop to put away" capsule removes it from the board; `SelectionBar` also puts selections away, duplicates them,
 * keeps them as kits, or chooses looks.
 *
 * A long press on the bare drawing or a panel's free cells (or a right click) opens `SpawnMenu` there; a part tapped
 * in it lands at the press. Other surfaces (such as the brush studio) lift new parts onto the board through `ref`'s
 * `lift`, in edit mode or not.
 */
export function BoardView(props: {
  board: BoardStore;
  /** The workspaces whose active board `board` is; a switch drops what is being dragged, the selection and menus. */
  workspaces?: WorkspaceControls;
  kits: ReturnType<typeof createKits>;
  session: Pick<PaintSession, 'size' | 'library' | 'brush'>;
  editing: boolean;
  /** Which section the unified Options & Parts dialog is open on, or `undefined` while closed. */
  catalog: CatalogTarget | undefined;
  /** The drawing's file commands for the dialog's File section, guarded by the host. */
  files: FileCommandSet;
  onOpenCatalog: (target: CatalogTarget) => void;
  onCloseCatalog: () => void;
  /** Enters layout edit mode (from Parts & Options → Interface → Edit layout). */
  onEnterEdit: () => void;
  /** Exits layout edit mode (from the floating Edit bar's Done button). */
  onExitEdit: () => void;
  /** The swatch whose panel is open; the panels of the swatches it lies in show too. */
  openPanel: string | undefined;
  onOpenPanel: (owner: string | undefined) => void;
  onPopup: (anchor: Element, popup: Popup) => void;
  /** Receives the board's commands for other surfaces once it is made, and `undefined` when it is disposed. */
  ref?: (controls: BoardControls | undefined) => void;
}) {
  const interaction = createBoardInteraction({
    board: props.board,
    workspaces: () => props.workspaces,
    kits: props.kits,
    session: props.session,
    editing: () => props.editing,
    catalog: () => props.catalog,
    openPanel: () => props.openPanel,
    onOpenPanel: (owner) => props.onOpenPanel(owner),
    onCloseCatalog: () => props.onCloseCatalog()
  });

  // GPU faces lay out from anchor rects; moving panels, drag previews and the Edit bar change no anchor size.
  const faceBoard = useContext(FaceBoardContext);
  createEffect(
    () => [interaction.visible(), interaction.drag(), interaction.editBarPos(), interaction.selection()],
    () => {
      faceBoard?.invalidate();
    }
  );

  props.ref?.({
    lift: interaction.liftExternalPart,
    place: interaction.placeExternalPart,
    carrying: () => interaction.lifted()?.carried === true,
    ...(paintDebugEnabled
      ? {
          debug: {
            visible: interaction.visible,
            view: interaction.view,
            overlay: interaction.overlay,
            selection: interaction.selection,
            boardSelectionRect: interaction.boardSelectionRect,
            sizable: interaction.sizable,
            spawn: interaction.spawn,
            editBarPos: interaction.editBarPos,
            editBarRect: interaction.editBarRect,
            editBarSize: interaction.editBarSize,
            boardSafeArea: interaction.boardSafeArea,
            drag: interaction.drag,
            isCarried: interaction.isCarried,
            canChooseLooks: interaction.canChooseLooks,
            dockAction: interaction.dockAction,
            flashKit: interaction.flashKit,
            band: interaction.band,
            layer: interaction.layer,
            editBar: interaction.editBar,
            discardZone: interaction.discardZone,
            dispatch: interaction.dispatch,
            setSelected: interaction.setSelected
          }
        }
      : {})
  });
  onCleanup(() => props.ref?.(undefined));

  const discardDrag = () => {
    const lifted = interaction.lifted();
    if ((props.editing || props.catalog !== undefined || lifted?.fromBox) && lifted?.carried) {
      return lifted;
    }

    const moving = interaction.panelDrag();
    if (props.editing && moving?.carried && !moving.owned) {
      return moving;
    }

    return undefined;
  };

  const openLooksPopup = () => {
    const id = interaction.sizable()?.part.id;
    const element = id ? document.querySelector(`[data-part="${CSS.escape(id)}"]`) : undefined;
    if (id && element) {
      props.onPopup(element, { kind: 'looks', id });
    }
  };

  return (
    <>
      <div
        ref={interaction.setLayer}
        class={styles.board}
        data-editing={props.editing ? '' : undefined}
        data-carrying={interaction.lifted()?.carried ? '' : undefined}
      >
        <Show when={props.editing}>
          <div
            class={styles.bare}
            onPointerDown={interaction.pressBoard}
            onContextMenu={interaction.openSpawnFromMenuKey}
          />
        </Show>

        <For each={interaction.visible()} keyed={(entry) => entry.panel.id}>
          {(entry) => (
            <BoardPanel
              entry={entry()}
              editing={props.editing}
              view={interaction.view()}
              panelDrag={interaction.panelDrag()}
              joinHoverId={interaction.joinHoverId()}
              carriedIds={interaction.carriedIds()}
              isCarried={interaction.isCarried}
              selection={interaction.selection()}
              chain={interaction.chain()}
              sizable={interaction.sizable()}
              onPanelPointerDown={interaction.pressPanelRim}
              onPanelContextMenu={interaction.openSpawnFromMenuKey}
              onFloatingGripDrag={interaction.startFloatingPanelDrag}
              onPartPointerDown={interaction.pressPart}
              onResizePointerDown={interaction.startResize}
              onToggleOpen={interaction.togglePanel}
              onPopup={props.onPopup}
            />
          )}
        </For>

        <Show when={props.editing}>
          <BoardSelectionOverlay
            showHint={!interaction.hinted() && !interaction.drag() && props.catalog === undefined}
            band={interaction.band()}
            selectionRect={interaction.boardSelectionRect()}
            showBar={!interaction.drag()}
            safeArea={interaction.boardSafeArea()}
            avoid={interaction.editBarRect()}
            sizableJoins={interaction.sizableJoins()}
            looks={interaction.canChooseLooks()}
            dock={interaction.dockAction()}
            kept={interaction.flashKit() !== undefined}
            onPutAway={interaction.putAwaySelected}
            onDuplicate={interaction.duplicateSelected}
            onKeep={interaction.keepSelected}
            onToggleDock={interaction.toggleDockSelected}
            onLooks={openLooksPopup}
          />
        </Show>
      </div>

      <Show when={props.editing && props.catalog === undefined && !interaction.drag() && interaction.editBarPos()}>
        {(pos) => (
          <EditBar
            ref={interaction.setEditBar}
            pos={pos()}
            onGripPointerDown={interaction.dragEditBar}
            onOpenParts={() => props.onOpenCatalog('parts')}
            onDone={() => props.onExitEdit()}
          />
        )}
      </Show>

      <Show when={discardDrag()}>
        {(current) => {
          const fromBox = () => {
            const active = current();
            return active.type === 'part' && active.fromBox;
          };
          return (
            <DiscardCapsule
              ref={interaction.setDiscardZone}
              fromBox={fromBox()}
              over={interaction.isPointOverDiscard(current().point)}
            />
          );
        }}
      </Show>

      <Show when={interaction.lifted()?.carried && interaction.lifted()}>
        {(current) => (
          <DragGhost
            drag={current()}
            overlay={interaction.overlay()}
            overDiscard={interaction.isPointOverDiscard(current().point)}
          />
        )}
      </Show>

      <RegionBoundary
        name="Parts and Options"
        shown={props.catalog !== undefined}
        onClose={() => props.onCloseCatalog()}
      >
        <PartsTray
          open={props.catalog !== undefined}
          initial={props.catalog}
          away={interaction.lifted()?.carried === true}
          presets={props.session.library.presets}
          kits={props.kits}
          files={props.files}
          onBoard={interaction.onBoardKinds()}
          flashKit={interaction.flashKit()}
          onLift={(event, kind) => interaction.startNewPart(event, kind)}
          onLiftKit={(event, kit) => interaction.startKitDrag(event, kit)}
          onReset={() => props.board.reset()}
          workspaces={props.workspaces}
          onEditLayout={() => props.onEnterEdit()}
          onClose={() => props.onCloseCatalog()}
        />
      </RegionBoundary>

      <Show when={props.editing && interaction.spawn()}>
        {(open) => (
          <RegionBoundary name="The part menu" onClose={interaction.closeSpawnMenu}>
            <SpawnMenu
              at={{ x: open().at.x - interaction.overlay().x, y: open().at.y - interaction.overlay().y }}
              pressedAt={open().at}
              held={open().held}
              view={props.session.size()}
              hidden={interaction.lifted()?.carried === true}
              presets={props.session.library.presets}
              kits={props.kits}
              onLift={(event, kind) => interaction.startNewPart(event, kind, open().at)}
              onLiftKit={(event, kit) => interaction.startKitDrag(event, kit, open().at)}
              onClose={interaction.closeSpawnMenu}
            />
          </RegionBoundary>
        )}
      </Show>
    </>
  );
}

/** The board's commands for surfaces other than its own panels and catalog; see `BoardView`'s `ref`. */
export type BoardControls = {
  /**
   * Lifts a new part of `kind` and `span` (one cell by default) for the press `event`, as a part taken from the
   * catalog: it follows the pointer and lands where it is let go, on a plate or as a new one, in edit mode or not. The
   * press's `currentTarget` is where the part is held from. The caller keeps the pointer's events coming, as by
   * capturing it.
   */
  lift: (event: PointerEvent, kind: string, span?: Span) => void;
  /**
   * Puts a new part of `kind` and `span` (one cell by default) on the board at once, on a plate of its own where it
   * covers no other panel (see `freeSpot`), as the keyboard's way to do what `lift` does by dragging.
   */
  place: (kind: string, span?: Span) => void;
  /** Whether a lifted part is being carried, having moved off where it was pressed; reactive. */
  carrying: () => boolean;
  /** Dev-only live board inspection accessors and reducer dispatch; omitted in production builds. */
  debug?: BoardDebugBridge;
};

/** Dev-only live accessors into `createBoardInteraction`, reading existing state without duplicating signals. */
export type BoardDebugBridge = {
  visible: () => readonly VisiblePanelEntry[];
  view: () => BoardViewMetrics;
  overlay: () => Point;
  selection: () => ReadonlySet<string>;
  boardSelectionRect: () => Rect | undefined;
  sizable: () => { panel: Panel; part: Part } | undefined;
  spawn: () => SpawnState | undefined;
  editBarPos: () => Point | undefined;
  editBarRect: () => Rect | undefined;
  editBarSize: () => { width: number; height: number };
  boardSafeArea: () => Rect;
  drag: () => Drag | undefined;
  isCarried: (id: string) => boolean;
  canChooseLooks: () => boolean;
  dockAction: () => 'dock' | 'undock' | undefined;
  flashKit: () => string | undefined;
  band: () => Rect | undefined;
  layer: () => HTMLElement | undefined;
  editBar: () => HTMLElement | undefined;
  discardZone: () => HTMLElement | undefined;
  dispatch: (event: BoardInteractionEvent) => BoardInteractionResult;
  setSelected: (ids: ReadonlySet<string>) => void;
};
