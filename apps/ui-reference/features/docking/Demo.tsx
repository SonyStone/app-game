import {
  createDockSash,
  createDockState,
  Dock,
  DOCK_FLIP_ATTRIBUTE,
  DOCK_OVERLAY_Z_INDEX,
  flipTransition,
  rectStyle,
  useDock,
  type DockGroupApi
} from 'solid-dock';
import { createMemo, createStore, For, Show, untrack } from 'solid-js';
import { wire } from '../../src/wire/Wire';
import styles from './Demo.module.css';

/**
 * A painting-app workspace in wireframe: Layers and Brushes share a tab strip on the left, Canvas sits over
 * Timeline. `solid-dock` does all of the behaviour; this file only declares the panels and draws the parts.
 *
 * Parts, for the callouts and the story: `dock` for the whole layout; `group-<first panel>`, `strip-<first panel>` and
 * `grip-<first panel>` for a group's window, tab strip and grip; `tab-<panel>` for tabs; `panel-<panel>` for the
 * panels' content; `sash-vertical` / `sash-horizontal` for the sashes by the way their bar runs; `drop-preview` and
 * `ghost` while a drag is on.
 */
export default function DockingDemo() {
  const [layout, setLayout] = createStore(createDockState(initialLayout));

  return (
    <Dock.Root
      state={layout}
      setState={setLayout}
      class={styles.root}
      data-part="dock"
      transition={flipTransition({ duration: 260 })}
      panels={
        <>
          <Dock.Panel id="layers" title="Layers">
            <LayersPanel />
          </Dock.Panel>
          <Dock.Panel id="brushes" title="Brushes">
            <BrushesPanel />
          </Dock.Panel>
          <Dock.Panel id="canvas" title="Canvas" minWidth={80}>
            <CanvasPanel />
          </Dock.Panel>
          <Dock.Panel id="timeline" title="Timeline">
            <TimelinePanel />
          </Dock.Panel>
        </>
      }
    >
      <Dock.Windows>{(group) => <GroupWindow group={group} />}</Dock.Windows>
      <Sashes />
      <Dock.Panels>
        {(panel) => (
          <div
            class={styles.panel}
            style={panel.style()}
            data-part={`panel-${panel.id}`}
            {...{ [DOCK_FLIP_ATTRIBUTE]: `panel:${panel.id}` }}
          >
            {panel.content}
          </div>
        )}
      </Dock.Panels>
      <Dock.DropIndicator>
        {(preview) => (
          <div
            class={styles.dropPreview}
            style={{ ...rectStyle(preview().rect), 'pointer-events': 'none', 'z-index': DOCK_OVERLAY_Z_INDEX }}
            data-part="drop-preview"
          />
        )}
      </Dock.DropIndicator>
      <DragGhost />
    </Dock.Root>
  );
}

/** The workspace the demo starts from; sizes are flex weights. */
const initialLayout = {
  row: [
    { group: ['layers', 'brushes'] },
    { column: [{ group: ['canvas'] }, { group: ['timeline'] }], sizes: [2.6, 1] }
  ],
  sizes: [1.25, 2.4]
} satisfies Parameters<typeof createDockState>[0];

/** A group's window: the tab strip with a grip that drags the whole group, over the slot its active panel covers. */
function GroupWindow(props: { group: DockGroupApi }) {
  const { group } = props;
  const name = () => group.panels()[0];

  return (
    <section
      {...group.props}
      class={styles.group}
      data-dragging={group.dragging() ? '' : undefined}
      data-part={`group-${name()}`}
    >
      <header class={styles.header}>
        <div ref={group.tabListRef} role="tablist" class={styles.tabs} data-part={`strip-${name()}`}>
          <For each={group.panels()}>
            {(panelId) => (
              <Dock.Tab id={panelId}>
                {(tab) => (
                  <div
                    {...tab.props}
                    class={styles.tab}
                    data-part={`tab-${panelId}`}
                    data-dragging={tab.dragging() ? '' : undefined}
                  >
                    {tab.title()}
                  </div>
                )}
              </Dock.Tab>
            )}
          </For>
        </div>
        <span
          {...group.handleProps}
          class={styles.grip}
          role="button"
          aria-label="Move group"
          data-part={`grip-${name()}`}
        />
      </header>
      <div ref={group.contentRef} class={styles.content} />
    </section>
  );
}

/**
 * One sash for every gap between a split's children: a short bar marks it and darkens while it is dragged. Must be a
 * child of `<Dock.Root>`.
 *
 * It does what `<Dock.Sashes>` does but keys each sash by its split as well as by the child before the gap.
 * `<Dock.Sashes>` keys by the child alone, so when a drop wraps that child in a new split (Canvas split by Brushes),
 * the old sash survives with its old split: it lies flat on the neighbouring sash, swallows its presses and resizes
 * nothing, and the new gap gets no sash.
 */
function Sashes() {
  const dock = useDock();
  const gaps = createMemo(() =>
    Object.entries(dock.state.nodes).flatMap(([splitId, node]) =>
      node.type === 'split' ? node.children.slice(0, -1).map((before) => ({ splitId, before })) : []
    )
  );

  return (
    <For each={gaps()} keyed={(gap) => `${gap.splitId}/${gap.before}`}>
      {(gap) => {
        const sash = createDockSash(untrack(gap).splitId, untrack(gap).before);
        // A row split stacks its children side by side, so its sash is a vertical bar.
        const orientation = () => (sash.direction() === 'row' ? 'vertical' : 'horizontal');

        return (
          <div
            {...sash.props}
            class={styles.sash}
            data-orientation={orientation()}
            data-dragging={sash.dragging() ? '' : undefined}
            data-part={`sash-${orientation()}`}
          />
        );
      }}
    </For>
  );
}

/**
 * The tab that follows the pointer during a drag, centred under it. Drawn inside the dock, unlike
 * `<Dock.DragPreview>`, which portals to the body, so it stays within the demo's box. Must be a child of `<Dock.Root>`.
 */
function DragGhost() {
  const dock = useDock();

  return (
    <Show when={dock.drag.session()}>
      {(session) => {
        const at = () => dock.toRootPoint(session().point) ?? { x: 0, y: 0 };
        const subject = () => session().subject;
        const label = () => {
          const current = subject();
          return current.type === 'panel' ? (dock.panel(current.panelId)?.title ?? current.panelId) : 'Group';
        };

        return (
          <div
            class={styles.ghost}
            data-part="ghost"
            style={{ transform: `translate(calc(${at().x}px - 50%), ${at().y + 22}px)` }}
          >
            {label()}
          </div>
        );
      }}
    </Show>
  );
}

/** Layer rows: a thumbnail and a name bar; the second row is selected. */
function LayersPanel() {
  return (
    <div class={styles.list}>
      <For each={['70%', '52%', '64%', '40%']}>
        {(width, index) => (
          <span class={styles.row} data-selected={index() === 1 ? '' : undefined}>
            <i class={styles.thumb} />
            <span class={wire.bar} style={{ width }} />
          </span>
        )}
      </For>
    </div>
  );
}

/** Brush tips of growing size in a grid. */
function BrushesPanel() {
  return (
    <div class={styles.brushes}>
      <For each={[0.3, 0.45, 0.6, 0.8, 1, 0.5, 0.7, 0.9]}>
        {(size) => (
          <span class={styles.brush}>
            <i style={{ width: `${size * 1.3}em`, height: `${size * 1.3}em` }} />
          </span>
        )}
      </For>
    </div>
  );
}

/** A sheet on the pasteboard with a placeholder scribble. */
function CanvasPanel() {
  return (
    <div class={styles.pasteboard}>
      <svg class={styles.sheet} viewBox="0 0 120 80" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <rect width="120" height="80" rx="3" />
        <path d="M18 56c10-22 22-30 32-20s16 14 26 0 18-18 26-8" />
      </svg>
    </div>
  );
}

/** A strip of frame cells with a playhead. */
function TimelinePanel() {
  return (
    <div class={styles.timeline}>
      <span class={styles.ruler} />
      <span class={styles.frames}>
        <For each={Array.from({ length: 14 }, (_, index) => index)}>
          {(index) => <i data-key={index % 4 === 0 ? '' : undefined} />}
        </For>
      </span>
      <span class={styles.playhead} />
    </div>
  );
}
