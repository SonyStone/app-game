import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { For, Show, untrack } from 'solid-js';
import type { BrushPreset } from '../../../features/brush-library';
import type { ToolLoan } from '../../../features/tool-loan';
import { partData, type Panel, type Rect } from '../board';
import { registerSemanticNode, semanticBoardId, semanticPanelId, semanticPartId } from '../debug/semanticTree';
import { FloatingGrip } from '../FloatingGrip';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { PartFrame } from '../PartFrame';
import { kindLabel, lookOf, partDefinition } from '../parts';
import type { Popup } from '../parts/definition';
import type { VisiblePanelEntry } from '../windows';
import { rectStyle } from './boardGeometry';
import { createOpenerStroke } from './createOpenerStroke';
import { createPartHold } from './createPartHold';
import { Plate, hasCutout } from './Plate';

/** Stable semantic groups and widget mounts. Only true containers draw a local surface. */
export function BoardPanel(props: {
  entry: VisiblePanelEntry;
  editing: boolean;
  view: Rect;
  lifted?: boolean;
  isCarried: (id: string) => boolean;
  selection: ReadonlySet<string>;
  chain: ReadonlySet<string>;
  onFloatingGripDrag: (e: PointerEvent, entry: VisiblePanelEntry) => void;
  onSelectPart: (id: string) => boolean;
  onToggleOpen: (id: string) => void;
  /** A part of the pen menu that ends it was used; see `definePart`'s `endsMenu`. */
  onEndMenu?: () => void;
  onPopup: (anchor: Element, popup: Popup, control?: Element | null) => void;
  presets: () => readonly BrushPreset[];
  /** Lends the tool of a part while it is held; see `createToolLoan`. */
  borrowTool?: (drawing?: PointerEvent) => ToolLoan | undefined;
}) {
  const grid = useGrid();
  const hold = createPartHold((drawing) => props.borrowTool?.(drawing));
  const openerStroke = createOpenerStroke();
  const panel = () => props.entry.panel;
  const frame = () => props.entry.frame;
  const relative = (r: Rect) => rectStyle({ ...r, left: r.left - frame().rect.left, top: r.top - frame().rect.top });
  /** The pen menu as it is called, not its plate in Edit layout, or the folder in its place. */
  const called = () => !!props.entry.called;
  let panelElement: HTMLDivElement | undefined;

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
      zTier: () => (panel().owner || called() ? 5 : panel().floating ? 2 : 0),
      meta: () => {
        const current = panel();

        return {
          panelId: current.id,
          floating: current.floating === true,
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
      class={[styles.panel, (panel().owner !== undefined || called()) && styles.owned]}
      role="group"
      aria-label={panelLabel(panel())}
      data-panel={panel().id}
      data-has-cutouts={!props.editing && panel().parts.some((p) => hasCutout(p, grid)) ? '' : undefined}
      data-floating={panel().floating && !called() ? '' : undefined}
      data-empty={!panel().parts.length ? '' : undefined}
      data-owned={panel().owner ? '' : undefined}
      data-pen-menu={called() ? '' : undefined}
      data-lifted={props.lifted ? '' : undefined}
      style={rectStyle(frame().rect)}
    >
      <Show when={panel().floating || panel().owner}>
        <Plate entries={[props.entry]} live={!props.editing} isCarried={props.isCarried} />
      </Show>
      <Show when={frame().grip}>
        {(grip) => <FloatingGrip style={relative(grip())} onDrag={(e) => props.onFloatingGripDrag(e, props.entry)} />}
      </Show>
      <Show when={props.editing && panel().pen}>
        <span class={styles.penMenuName}>Pen menu</span>
      </Show>
      <Show when={props.editing && !panel().parts.length}>
        <span class={styles.emptyPanel}>Drop parts here</span>
      </Show>
      <For each={panel().parts} keyed={(part) => part.id}>
        {(part) => {
          // The lifted part, or a carried block's parts, show only where they would land.
          const rect = () => frame().tiles.get(part().id)!;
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
                const box = rect();

                return { ...box, left: props.view.left + box.left, top: props.view.top + box.top };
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
                  ...(definition?.hasPopup &&
                    !props.editing && {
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
              id={'lego-tile-' + part().id}
              aria-label={props.editing ? partName() : undefined}
              aria-pressed={props.editing ? (isSelected() ? 'true' : 'false') : undefined}
              data-part={part().id}
              data-cutout={!props.editing && hasCutout(part(), grid) ? '' : undefined}
              data-stroke-area={!props.editing && partDefinition(part().kind)?.takesPoint ? '' : undefined}
              data-lifted={isLifted() ? '' : undefined}
              data-open={props.chain.has(part().id) ? '' : undefined}
              data-selected={isSelected() ? '' : undefined}
              style={relative(rect())}
              onPointerDown={(event) => {
                const definition = partDefinition(part().kind);
                if (!props.editing && !called() && definition?.lends) {
                  hold(event);
                } else if (!props.editing && (definition?.owned || definition?.hasPopup)) {
                  openerStroke(event);
                }
              }}
              onClick={(event) => {
                if (called() && partDefinition(part().kind)?.endsMenu && event.target.closest('button')) {
                  props.onEndMenu?.();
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
    </div>
  );
}

function panelLabel(panel: Panel) {
  return panel.pen ? 'Pen menu' : panel.owner ? 'Folder panel' : panel.floating ? 'Floating panel' : 'Tool panel';
}
