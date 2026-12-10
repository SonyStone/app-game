import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEffect, createSignal, For, onSettled, Show, useContext } from 'solid-js';
import { isViewMeasured } from '../../features/camera';
import type { PaintSession } from '../../features/session';
import { findPart, ownedPanel, partData, type Point, type Span } from './board';
import { BoardSelectionOverlay, DiscardCapsule, EditBar } from './boardView/BoardEditChrome';
import { insideRect } from './boardView/boardGeometry';
import { BoardPanel } from './boardView/BoardPanel';
import { createBoardInteraction } from './boardView/createBoardInteraction';
import { DragGhost } from './boardView/DragGhost';
import { registerSemanticNode, semanticBoardId, semanticOverlayId } from './debug/semanticTree';
import { FaceBoardContext } from './GpuFace';
import type { FileCommandSet } from './FileMenu';
import type { createKits } from './kits';
import styles from './LegoStudio.module.css';
import { partDefinition } from './parts';
import type { Popup } from './parts/definition';
import { PartsTray, type CatalogTarget } from './PartsTray';
import { RegionBoundary } from './RegionBoundary';
import { SpawnMenu, spawnMenuRect } from './SpawnMenu';
import type { BoardStore, WorkspaceControls } from './workspaces';

type BoardOperatorResult = ReturnType<PaintSession['commands']['operators']['dispatch']> | void;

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
  session: {
    host: Pick<PaintSession['host'], 'size'>;
    tools: Pick<PaintSession['tools'], 'library' | 'current'>;
  };
  editing: boolean;
  /** Which section the unified Options & Parts dialog is open on, or `undefined` while closed. */
  catalog: CatalogTarget | undefined;
  /** The drawing's file commands for the dialog's File section, guarded by the host. */
  files: FileCommandSet;
  onOpenCatalog: (target: CatalogTarget) => BoardOperatorResult;
  onCloseCatalog: () => void;
  /** Enters layout edit mode (from Parts & Options → Interface → Edit layout). */
  onEnterEdit: () => BoardOperatorResult;
  /** Exits layout edit mode (from the floating Edit bar's Done button). */
  onExitEdit: () => BoardOperatorResult;
  /** The swatch whose panel is open; the panels of the swatches it lies in show too. */
  openPanel: string | undefined;
  onOpenPanel: (owner: string | undefined) => void;
  /** Positions a popup at anchor. Only its opening control is exempt from outside-press dismissal. */
  onPopup: (anchor: Element, popup: Popup, control?: Element | null) => void;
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

  // Laid out from the unmeasured stage, docked parts take placeholder sizes: the board stays hidden then, and its
  // parts slide and resize with transitions only from the frame after its first measured one, which so shows them
  // where they belong instead of growing into place (see `data-view` in LegoStudio.module.css).
  const measured = () => isViewMeasured(props.session.host.size());
  const [settled, setSettled] = createSignal(false);
  createEffect(measured, (ready) => {
    if (!ready) {
      setSettled(false);
      return;
    }

    // The first frame is styled with transitions off; the second turns them on with nothing left to animate.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setSettled(true));
    });
    return () => cancelAnimationFrame(frame);
  });
  const viewState = () => (!measured() ? 'unmeasured' : settled() ? undefined : 'settling');

  let boardLayerElement: HTMLDivElement | undefined;
  let selectionBarElement: HTMLElement | undefined;

  const openLooksPopup = () => {
    const id = interaction.sizable()?.part.id;
    const scope = paintDebugEnabled ? interaction.debug?.layer() : undefined;
    const element = id
      ? ((scope ?? document).querySelector(`[data-part="${CSS.escape(id)}"]`) ??
        document.querySelector(`[data-part="${CSS.escape(id)}"]`))
      : undefined;
    if (id && element && interaction.canChooseLooks()) {
      props.onPopup(element, { kind: 'looks', id });
      return true;
    }

    return false;
  };

  if (paintDebugEnabled) {
    registerSemanticNode({
      id: semanticBoardId,
      nodeKind: 'board',
      role: 'region',
      name: () => 'Tool board',
      element: () => boardLayerElement,
      fallbackRect: () => {
        const view = interaction.view();
        return { left: view.left, top: view.top, width: view.width, height: view.height };
      },
      meta: () => ({
        editing: props.editing,
        carrying: interaction.lifted()?.carried === true,
        openPanel: props.openPanel ?? null
      }),
      actions: {
        openSpawnMenu: (point: Point) =>
          props.editing &&
          !!interaction.debug &&
          !interaction.debug.isBusy() &&
          Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
          insideRect(point, interaction.view()) &&
          interaction.debug.dispatch({ type: 'open-spawn-menu', point }).handled === true,
        enterEdit: () => props.onEnterEdit(),
        exitEdit: () => props.onExitEdit(),
        openCatalog: (target: CatalogTarget = 'parts') => props.onOpenCatalog(target),
        closeCatalog: () => props.onCloseCatalog(),
        openPanel: (owner?: unknown) => {
          if (owner !== undefined) {
            if (typeof owner !== 'string' || interaction.isCarried(owner)) {
              return false;
            }

            const visibleBoard = { panels: interaction.visible().map(({ panel }) => panel) };
            const found = findPart(visibleBoard, owner);
            if (
              !found || found.part[partData]?.invalid || !partDefinition(found.part.kind)?.owned ||
              (!props.editing && !ownedPanel(props.board.latest(), owner))
            ) {
              return false;
            }
          }

          props.onOpenPanel(owner);
          return true;
        }
      }
    });
  }

  // Handed out once the board has settled, not while it renders: the host keeps the controls in a signal.
  onSettled(() => {
    props.ref?.({
      lift: interaction.liftExternalPart,
      place: interaction.placeExternalPart,
      carrying: () => interaction.lifted()?.carried === true,
      ...(paintDebugEnabled && interaction.debug
        ? {
            debug: {
              ...interaction.debug,
              openLooksPopup
            }
          }
        : {})
    });

    return () => props.ref?.(undefined);
  });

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

  return (
    <>
      <div
        ref={
          paintDebugEnabled
            ? (element) => {
                boardLayerElement = element;
                interaction.setLayer(element);
              }
            : interaction.setLayer
        }
        class={styles.board}
        role="region"
        aria-label="Tool board"
        data-view={viewState()}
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
              onSelectPart={interaction.selectPart}
              onResizePointerDown={interaction.startResize}
              onToggleOpen={interaction.togglePanel}
              onPopup={props.onPopup}
              presets={props.session.tools.library.presets}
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
            selectionBarRef={
              paintDebugEnabled
                ? (element) => {
                    selectionBarElement = element;
                  }
                : undefined
            }
          />
        </Show>

        {paintDebugEnabled && (
          <Show
            when={
              props.editing && !interaction.band() && Boolean(interaction.boardSelectionRect()) && !interaction.drag()
            }
          >
            {(_shown) => {
              registerSemanticNode({
                id: semanticOverlayId('selectionBar'),
                nodeKind: 'overlay',
                role: 'toolbar',
                name: () => 'Selected parts',
                element: () => selectionBarElement,
                zTier: () => 6,
                meta: () => ({
                  overlay: 'selectionBar',
                  kind: 'bar',
                  selectedIds: [...interaction.selection()],
                  looks: interaction.canChooseLooks(),
                  dock: interaction.dockAction() ?? null,
                  kept: interaction.flashKit() !== undefined
                }),
                ready: () => selectionBarElement !== undefined,
                actions: {
                  openLooks: openLooksPopup,
                  putAway: interaction.putAwaySelected,
                  duplicate: interaction.duplicateSelected,
                  keep: interaction.keepSelected,
                  toggleDock: interaction.toggleDockSelected
                }
              });
              return null;
            }}
          </Show>
        )}
      </div>

      <Show when={props.editing && props.catalog === undefined && !interaction.drag() && interaction.editBarPos()}>
        {(pos) => {
          let editBarElement: HTMLElement | undefined;
          if (paintDebugEnabled) {
            registerSemanticNode({
              id: semanticOverlayId('editBar'),
              nodeKind: 'overlay',
              role: 'toolbar',
              name: () => 'Edit layout',
              element: () => editBarElement,
              fallbackRect: () => {
                const origin = interaction.overlay();
                const currentPos = pos();
                const size = interaction.debug?.editBarSize();
                return size
                  ? { left: origin.x + currentPos.x, top: origin.y + currentPos.y, width: size.width, height: size.height }
                  : null;
              },
              zTier: () => 930,
              meta: () => {
                const currentPos = pos();
                return {
                  overlay: 'editBar',
                  kind: 'bar',
                  pos: { x: currentPos.x, y: currentPos.y }
                };
              },
              ready: () => editBarElement !== undefined,
              actions: {
                openParts: () => props.onOpenCatalog('parts'),
                onDone: () => props.onExitEdit(),
                close: () => props.onExitEdit()
              }
            });
          }

          const setEditBarRef = paintDebugEnabled
            ? (element: HTMLElement) => {
                editBarElement = element;
                interaction.setEditBar(element);
              }
            : interaction.setEditBar;

          return (
            <EditBar
              ref={setEditBarRef}
              pos={pos()}
              onGripPointerDown={interaction.dragEditBar}
              onOpenParts={() => props.onOpenCatalog('parts')}
              onDone={() => props.onExitEdit()}
            />
          );
        }}
      </Show>

      <Show when={discardDrag()}>
        {(current) => {
          let discardElement: HTMLElement | undefined;
          const fromBox = () => {
            const active = current();
            return active.type === 'part' && active.fromBox;
          };
          if (paintDebugEnabled) {
            registerSemanticNode({
              id: semanticOverlayId('discardCapsule'),
              nodeKind: 'overlay',
              role: 'status',
              name: () => (fromBox() ? 'Drop to cancel' : 'Drop to put away'),
              element: () => discardElement,
              zTier: () => 955,
              meta: () => ({
                overlay: 'discardCapsule',
                kind: 'bar',
                fromBox: fromBox(),
                over: interaction.isPointOverDiscard(current().point)
              }),
              ready: () => discardElement !== undefined,
              actions: {}
            });
          }

          const setDiscardRef = paintDebugEnabled
            ? (element: HTMLElement) => {
                discardElement = element;
                interaction.setDiscardZone(element);
              }
            : interaction.setDiscardZone;

          return (
            <DiscardCapsule
              ref={setDiscardRef}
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
          presets={props.session.tools.library.presets}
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
        {(open) => {
          let spawnElement: HTMLElement | undefined;
          if (paintDebugEnabled) {
            registerSemanticNode({
              id: semanticOverlayId('spawnMenu'),
              nodeKind: 'overlay',
              role: 'dialog',
              name: () => 'Add part',
              element: () => spawnElement,
              rect: () => spawnMenuRect(spawnElement),
              fallbackRect: () => {
                const at = open().at;
                return {
                  left: at.x - spawnRingFallbackRadius,
                  top: at.y - spawnRingFallbackRadius,
                  width: spawnRingFallbackRadius * 2,
                  height: spawnRingFallbackRadius * 2
                };
              },
              zTier: () => 940,
              meta: () => ({
                overlay: 'spawnMenu',
                kind: 'menu',
                at: { x: open().at.x, y: open().at.y },
                hidden: interaction.lifted()?.carried === true,
                held: open().held !== undefined
              }),
              ready: () => spawnElement !== undefined,
              actions: {
                close: interaction.closeSpawnMenu
              }
            });
          }

          return (
            <RegionBoundary name="The part menu" onClose={interaction.closeSpawnMenu}>
              <SpawnMenu
                debugRef={
                  paintDebugEnabled
                    ? (element) => {
                        spawnElement = element;
                      }
                    : undefined
                }
                at={{ x: open().at.x - interaction.overlay().x, y: open().at.y - interaction.overlay().y }}
                pressedAt={open().at}
                held={open().held}
                view={props.session.host.size()}
                hidden={interaction.lifted()?.carried === true}
                presets={props.session.tools.library.presets}
                kits={props.kits}
                onLift={(event, kind) => interaction.startNewPart(event, kind, open().at)}
                onLiftKit={(event, kit) => interaction.startKitDrag(event, kit, open().at)}
                onClose={interaction.closeSpawnMenu}
              />
            </RegionBoundary>
          );
        }}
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
export type BoardDebugBridge = NonNullable<ReturnType<typeof createBoardInteraction>['debug']> & {
  /** Opens the Look chooser popup for the single selected look-capable part, matching `SelectionBar`'s Look button. */
  openLooksPopup: () => boolean;
};

/** Fallback hit-box radius around `SpawnMenu`'s anchor when unlaid-out in jsdom. */
const spawnRingFallbackRadius = 84;
