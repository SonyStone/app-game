import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createMemo, For, Show, untrack } from 'solid-js';
import type { BrushPreset } from '../../../features/brush-library';
import { cellGap, partData, partsBounds, type Panel, type Part, type Point, type Span } from '../board';
import {
  registerSemanticNode,
  semanticBoardId,
  semanticPanelId,
  semanticPartId
} from '../debug/semanticTree';
import { FloatingGrip } from '../FloatingGrip';
import { joinsAttribute, panelEdges, partEdges, partJoins, sameCells } from '../fusion';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { PartFrame } from '../PartFrame';
import { kindLabel, lookOf, partDefinition, partGroup, partStretch } from '../parts';
import type { Popup } from '../parts/definition';
import { partHeightPx, type BoardViewMetrics, type VisiblePanelEntry } from './boardGeometry';
import type { PanelDrag } from './boardInteraction';

/** A panel on the board, rendering its parts, optional floating grip, empty prompt, and resize corner handle. */
export function BoardPanel(props: {
  entry: VisiblePanelEntry;
  editing: boolean;
  view: BoardViewMetrics;
  panelDrag: PanelDrag | undefined;
  joinHoverId: string | undefined;
  carriedIds: string;
  isCarried: (id: string) => boolean;
  selection: ReadonlySet<string>;
  chain: ReadonlySet<string>;
  sizable: { panel: Panel; part: Part } | undefined;
  onPanelPointerDown: (event: PointerEvent, panel: Panel, origin: Point) => void;
  onPanelContextMenu: (event: MouseEvent) => void;
  onFloatingGripDrag: (event: PointerEvent, panel: Panel, origin: Point) => void;
  onPartPointerDown: (event: PointerEvent, panel: Panel, part: Part, origin: Point) => void;
  /** Selects a part in edit mode via keyboard or assistive-technology activation, matching a pointer tap. */
  onSelectPart: (partId: string) => void;
  onResizePointerDown: (event: PointerEvent, panelId: string, partId: string, span: Span) => void;
  onToggleOpen: (partId: string) => void;
  onPopup: (anchor: Element, popup: Popup, control?: Element | null) => void;
  /** Brush presets for naming preset tiles in edit-mode ARIA labels and semantic nodes. */
  presets?: () => BrushPreset[];
}) {
  const grid = useGrid();
  const panel = () => props.entry.panel;
  const frame = () => props.entry.frame;
  let panelElement: HTMLDivElement | undefined;

  // The sides each part fuses along, from the parts' cells alone: recomputed as parts move, never per frame. A
  // carried part's landing place fuses with nothing, nor does a part that failed to load.
  const fusing = createMemo(
    () => {
      const carried = new Set(props.carriedIds.split('\n'));
      return panel().parts.filter((part) => !carried.has(part.id) && !part[partData]?.invalid);
    },
    { equals: sameCells }
  );
  const joins = createMemo(() => partJoins(fusing(), partGroup));
  const edges = createMemo(() => panelEdges(frame().rect, props.view));
  const panelBounds = createMemo(() => partsBounds(panel().parts));

  const isDockPreview = () => props.panelDrag?.panel === panel().id && props.panelDrag.dockPreview !== undefined;
  const partHeight = (part: Part) =>
    partHeightPx(part, panel(), frame().rect.height, panelBounds(), grid.pitch(), partStretch);

  if (paintDebugEnabled) {
    const panelId = untrack(() => props.entry.panel.id);
    registerSemanticNode({
      id: semanticPanelId(panelId),
      nodeKind: 'panel',
      parentId: semanticBoardId,
      role: 'group',
      name: () => panelLabel(panel()),
      element: () => panelElement,
      fallbackRect: () => ({
        left: props.view.left + frame().rect.left,
        top: props.view.top + frame().rect.top,
        width: frame().rect.width,
        height: frame().rect.height
      }),
      zTier: () => panelZTier(panel(), props.panelDrag?.panel),
      meta: () => {
        const current = panel();
        return {
          panelId: current.id,
          floating: current.floating === true,
          ...(current.dock !== undefined ? { dock: current.dock } : {}),
          ...(current.owner !== undefined ? { owner: current.owner } : {}),
          partIds: current.parts.map((part) => part.id),
          origin: { x: props.view.left + frame().origin.x, y: props.view.top + frame().origin.y },
          visible: true
        };
      },
      actions: {}
    });
  }

  return (
    <div
      ref={
        paintDebugEnabled
          ? (element) => {
              panelElement = element;
            }
          : undefined
      }
      class={[styles.panel, panel().owner !== undefined && styles.owned]}
      role="group"
      aria-label={panelLabel(panel())}
      data-panel={panel().id}
      data-dock={panel().dock}
      data-dock-preview={isDockPreview() ? '' : undefined}
      data-moving={props.panelDrag?.panel === panel().id ? '' : undefined}
      data-join-target={props.joinHoverId === panel().id ? '' : undefined}
      data-floating={panel().floating ? '' : undefined}
      data-empty={panel().parts.length === 0 ? '' : undefined}
      data-owned={panel().owner !== undefined ? '' : undefined}
      data-edges={joinsAttribute(edges())}
      data-keeps-panel
      style={{
        left: `${frame().rect.left}px`,
        top: `${frame().rect.top}px`,
        width: `${frame().rect.width}px`,
        height: `${frame().rect.height}px`,
        '--stud-x': `${frame().origin.x - frame().rect.left}px`,
        '--stud-y': `${frame().origin.y - frame().rect.top}px`
      }}
      onPointerDown={(event) => props.onPanelPointerDown(event, panel(), frame().origin)}
      onContextMenu={(event) => {
        if (props.editing && event.target === event.currentTarget) {
          props.onPanelContextMenu(event);
        }
      }}
    >
      <Show when={panel().floating && (!panel().dock || props.editing)}>
        <FloatingGrip onDrag={(event) => props.onFloatingGripDrag(event, panel(), frame().origin)} />
      </Show>
      <Show when={props.editing && panel().parts.length === 0}>
        <span class={styles.emptyPanel}>Drop parts here</span>
      </Show>
      {/*
       * The parts lie from the panel's cell (0, 0), which stays still while the panel grows or shrinks around a
       * carried part: the panel's edge moves at once, and only parts that change cells slide.
       */}
      <div
        class={styles.cells}
        style={{
          left: `${frame().origin.x - frame().rect.left}px`,
          top: `${frame().origin.y - frame().rect.top}px`
        }}
      >
        <For each={panel().parts} keyed={(part) => part.id}>
          {(part) => {
            // The lifted part, or a carried block's parts, show only where they would land.
            let partElement: HTMLDivElement | undefined;
            const isLifted = () => props.isCarried(part().id);
            const isSelected = () => props.editing && !isLifted() && props.selection.has(part().id);
            const partName = () => kindLabel(part().kind, props.presets?.() ?? []);

            if (paintDebugEnabled) {
              const panelId = untrack(() => props.entry.panel.id);
              const partId = untrack(() => part().id);
              registerSemanticNode({
                id: semanticPartId(partId),
                nodeKind: 'part',
                parentId: semanticPanelId(panelId),
                get role() {
                  return props.editing ? 'button' : 'group';
                },
                name: partName,
                element: () => partElement,
                fallbackRect: () => {
                  const current = part();
                  const join = joins().get(current.id);
                  const leftInset = join?.left ? 1 : 0;
                  const topInset = join?.top ? 1 : 0;
                  const rightOutset = join?.right ? 2 : 0;
                  const bottomOutset = join?.bottom ? 2 : 0;
                  return {
                    left: props.view.left + frame().origin.x + current.cell.column * grid.pitch() - leftInset,
                    top: props.view.top + frame().origin.y + current.cell.row * grid.pitch() - topInset,
                    width: grid.length(current.span.columns) + leftInset + rightOutset,
                    height: partHeight(current) + topInset + bottomOutset
                  };
                },
                meta: () => {
                  const current = part();
                  const currentPanel = panel();
                  const definition = partDefinition(current.kind);
                  return {
                    partId: current.id,
                    panelId: currentPanel.id,
                    kind: current.kind,
                    cell: {
                      column: current.cell.column || 0,
                      row: current.cell.row || 0,
                      columns: current.span.columns,
                      rows: current.span.rows
                    },
                    look: lookOf(current, grid.room(current.span)) ?? null,
                    floating: currentPanel.floating === true,
                    ...(currentPanel.dock !== undefined ? { dock: currentPanel.dock } : {}),
                    ...(currentPanel.owner !== undefined ? { owner: currentPanel.owner } : {}),
                    visible: true,
                    selected: isSelected(),
                    carried: isLifted(),
                    open: props.chain.has(current.id),
                    hasPopup: definition?.hasPopup === true,
                    invalid: Boolean(current[partData]?.invalid)
                  };
                },
                property: () => partDefinition(part().kind)?.property,
                get actions() {
                  const current = part();
                  const definition = partDefinition(current.kind);
                  if (current[partData]?.invalid || isLifted()) {
                    return {};
                  }

                  const togglePanel = () => {
                    if (props.editing) {
                      return props.onSelectPart(partId);
                    }

                    props.onToggleOpen(partId);
                  };
                  return {
                    ...(definition?.owned && { onOpen: togglePanel, togglePanel }),
                    ...(definition?.hasPopup && !props.editing && {
                      openPopup: (...args: unknown[]) => {
                        if (args.length || !partElement) {
                          return false;
                        }

                        props.onPopup(partElement, { kind: 'part', partKind: current.kind }, null);
                        return true;
                      }
                    })
                  };
                }
              });
            }

            return (
              <div
                ref={
                  paintDebugEnabled
                    ? (element) => {
                        partElement = element;
                      }
                    : undefined
                }
                class={styles.part}
                role={props.editing ? 'button' : undefined}
                tabindex={props.editing ? 0 : undefined}
                aria-label={props.editing ? partName() : undefined}
                aria-pressed={props.editing ? (isSelected() ? 'true' : 'false') : undefined}
                data-part={part().id}
                data-joins={joinsAttribute(joins().get(part().id))}
                data-edges={joinsAttribute(partEdges(part(), panel().parts, edges(), panel().floating))}
                data-lifted={isLifted() ? '' : undefined}
                data-open={props.chain.has(part().id) ? '' : undefined}
                data-selected={isSelected() ? '' : undefined}
                style={{
                  left: `${part().cell.column * grid.pitch()}px`,
                  top: `${part().cell.row * grid.pitch()}px`,
                  width: `${grid.length(part().span.columns)}px`,
                  height: `${partHeight(part())}px`
                }}
                onPointerDown={(event) => props.onPartPointerDown(event, panel(), part(), frame().origin)}
                onKeyDown={(event) => {
                  if (props.editing && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    props.onSelectPart(part().id);
                  }
                }}
                onClick={(event) => {
                  if (props.editing && event.detail === 0) {
                    props.onSelectPart(part().id);
                  }
                }}
              >
                <PartFrame
                  class={styles.content}
                  mode={props.editing ? 'edit' : 'live'}
                  kind={part().kind}
                  missing={!!part()[partData]?.invalid}
                  span={part().span}
                  look={lookOf(part(), grid.room(part().span))}
                  onPopup={props.onPopup}
                  open={props.chain.has(part().id)}
                  onOpen={() => props.onToggleOpen(part().id)}
                />
              </div>
            );
          }}
        </For>
        {/*
         * Outside the part, which clips its print, so the handle can be larger than a small part's corner.
         * Uses the part as the panel shows it: a docked or view-clamped part is shorter on screen than its stored
         * span, and the handle must sit on the visible corner and resize from that size.
         */}
        <Show
          when={
            props.sizable?.panel.id === panel().id &&
            panel().parts.find((candidate) => candidate.id === props.sizable?.part.id)
          }
        >
          {(part) => (
            <span
              class={styles.corner}
              aria-label="Resize"
              style={{
                left: `${(part().cell.column + part().span.columns) * grid.pitch() - cellGap}px`,
                top: `${part().cell.row * grid.pitch() + partHeight(part())}px`
              }}
              onPointerDown={(event) => props.onResizePointerDown(event, panel().id, part().id, part().span)}
            />
          )}
        </Show>
      </div>
    </div>
  );
}

/** Accessible label for a board panel based on its docking, floating, or folder role. */
function panelLabel(panel: Panel): string {
  if (panel.owner !== undefined) {
    return 'Folder panel';
  }

  if (panel.dock === 'left') {
    return 'Left docked panel';
  }

  if (panel.dock === 'right') {
    return 'Right docked panel';
  }

  if (panel.floating) {
    return 'Floating panel';
  }

  return 'Tool panel';
}

/** CSS z-index tier of `panel`, matching `LegoStudio.module.css` stacking order. */
function panelZTier(panel: Panel, movingPanelId: string | undefined): number {
  if (panel.id === movingPanelId) {
    return 3;
  }

  if (panel.owner !== undefined) {
    return 5;
  }

  if (panel.floating) {
    return 2;
  }

  return 0;
}
