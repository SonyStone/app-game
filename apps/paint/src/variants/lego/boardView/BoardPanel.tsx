import { createMemo, For, Show } from 'solid-js';
import { cellGap, partData, partsBounds, type Panel, type Part, type Point, type Span } from '../board';
import { FloatingGrip } from '../FloatingGrip';
import { joinsAttribute, panelEdges, partEdges, partJoins, sameCells } from '../fusion';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { PartFrame } from '../PartFrame';
import { lookOf, partGroup, partStretch } from '../parts';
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
  onResizePointerDown: (event: PointerEvent, panelId: string, partId: string, span: Span) => void;
  onToggleOpen: (partId: string) => void;
  onPopup: (anchor: Element, popup: Popup) => void;
}) {
  const grid = useGrid();
  const panel = () => props.entry.panel;
  const frame = () => props.entry.frame;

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

  return (
    <div
      class={[styles.panel, panel().owner !== undefined && styles.owned]}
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
            const isLifted = () => props.isCarried(part().id);
            return (
              <div
                class={styles.part}
                data-part={part().id}
                data-joins={joinsAttribute(joins().get(part().id))}
                data-edges={joinsAttribute(partEdges(part(), panel().parts, edges(), panel().floating))}
                data-lifted={isLifted() ? '' : undefined}
                data-open={props.chain.has(part().id) ? '' : undefined}
                data-selected={props.editing && !isLifted() && props.selection.has(part().id) ? '' : undefined}
                style={{
                  left: `${part().cell.column * grid.pitch()}px`,
                  top: `${part().cell.row * grid.pitch()}px`,
                  width: `${grid.length(part().span.columns)}px`,
                  height: `${partHeight(part())}px`
                }}
                onPointerDown={(event) => props.onPartPointerDown(event, panel(), part(), frame().origin)}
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
