import { createSignal, Errored, For, Match, Show, Switch } from 'solid-js';
import { wire, WirePage } from '../../src/wire/Wire';
import { cellStyle, createGridBoard, type Part, type Span } from './createGridBoard';
import styles from './Demo.module.css';

/**
 * A plate of wireframe parts on a 6×4 grid over a page. Edit shows the studs, shrinks the page to make room for the
 * box of parts along the bottom, and lets parts be dragged and sized by the selected one's corner handle; each part
 * shows more as it grows. The strip along the plate's top moves the plate.
 */
export default function LegoBoardDemo() {
  const board = createGridBoard({ columns: 6, rows: 4, parts: initialParts });
  const plate = createPlateGrip();

  return (
    <div class={styles.root} data-editing={board.editing() ? '' : undefined}>
      <div class={styles.work} data-part="work">
        <WirePage lines={3} class={styles.page} />
        <div class={styles.plate} data-part="plate" style={{ translate: plate.translate() }}>
          <div class={styles.grip} data-part="grip" {...plate.grip}>
            <span />
          </div>
          <div class={styles.cells} data-part="board" {...board.board}>
            <Show when={board.landing()}>
              {(part) => <div class={styles.landing} data-part="landing" style={cellStyle(part())} />}
            </Show>
            <For each={board.parts()} keyed={(part) => part.id}>
              {(part) => (
                <div class={styles.part} data-part={`part-${part().id}`} {...board.part(part().id)}>
                  <Errored fallback={<span class={styles.broken}>?</span>}>
                    <Widget span={part().span} />
                  </Errored>
                </div>
              )}
            </For>
            <div class={styles.handle} data-part="handle" {...board.handle} />
          </div>
        </div>
      </div>
      <div class={styles.tray} data-part="tray" aria-hidden="true">
        <span class={styles.trayHandle} />
        <div class={styles.trayParts}>
          <For each={trayParts}>{(columns) => <span class={styles.trayPart} style={{ '--columns': columns }} />}</For>
        </div>
      </div>
      <button
        class={[wire.button, styles.edit]}
        data-part="edit"
        aria-label={board.editing() ? 'Done editing' : 'Edit board'}
        aria-pressed={board.editing() ? 'true' : 'false'}
        onClick={() => board.setEditing(!board.editing())}
      >
        {board.editing() ? '✓' : '✎'}
      </button>
    </div>
  );
}

/**
 * A part's print, chosen by its size as an Android widget picks a layout: an icon at 1×1, a label beside it from two
 * cells wide, a slider from three, a vertical slider when tall and narrow, and a small chart from 2×2.
 */
function Widget(props: { span: Span }) {
  const look = () => lookOf(props.span);

  return (
    <div class={styles.widget} data-part="print" data-look={look()}>
      <span class={styles.icon} />
      <Switch>
        <Match when={look() === 'row' || look() === 'wide'}>
          <span class={styles.label} />
          <Show when={look() === 'wide'}>
            <span class={styles.track} />
          </Show>
        </Match>
        <Match when={look() === 'tall'}>
          <span class={styles.track} />
        </Match>
        <Match when={look() === 'card'}>
          <span class={styles.label} />
          <span class={styles.chart}>
            <For each={chartBars}>{(height) => <i style={{ height }} />}</For>
          </span>
        </Match>
      </Switch>
    </div>
  );
}

/** The look a part of `span` takes. */
function lookOf(span: Span) {
  if (span.columns >= 2 && span.rows >= 2) {
    return 'card';
  }

  if (span.rows >= 2) {
    return 'tall';
  }

  if (span.columns >= 3) {
    return 'wide';
  }

  return span.columns === 2 ? 'row' : 'icon';
}

/**
 * The plate's grip strip: dragging it moves the whole plate, in Live and in Edit; pressing the parts never does.
 * The offset is kept in the page's own pixels, so it stays right while Edit shrinks the page.
 */
function createPlateGrip() {
  const [offset, setOffset] = createSignal({ x: 0, y: 0 });
  let press: { pointerId: number; x: number; y: number; from: { x: number; y: number }; toLocal: number } | undefined;

  return {
    translate: () => `${offset().x}px ${offset().y}px`,
    grip: {
      onPointerDown(event: PointerEvent) {
        const element = event.currentTarget as HTMLElement;
        element.setPointerCapture(event.pointerId);
        press = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          from: offset(),
          toLocal: element.offsetWidth / element.getBoundingClientRect().width
        };
      },
      onPointerMove(event: PointerEvent) {
        if (event.pointerId !== press?.pointerId) {
          return;
        }

        setOffset({
          x: press.from.x + (event.clientX - press.x) * press.toLocal,
          y: press.from.y + (event.clientY - press.y) * press.toLocal
        });
      },
      onPointerUp(event: PointerEvent) {
        if (event.pointerId === press?.pointerId) {
          press = undefined;
        }
      }
    }
  };
}

/** The demo's parts, one of every look; part D's 1×1 cell is where the story starts. */
const initialParts: Part[] = [
  { id: 'a', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } },
  { id: 'b', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } },
  { id: 'c', cell: { column: 3, row: 0 }, span: { columns: 2, rows: 1 } },
  { id: 't', cell: { column: 5, row: 0 }, span: { columns: 1, rows: 2 } },
  { id: 'e', cell: { column: 1, row: 2 }, span: { columns: 2, rows: 1 } },
  { id: 'g', cell: { column: 3, row: 2 }, span: { columns: 1, rows: 1 } },
  { id: 'd', cell: { column: 0, row: 3 }, span: { columns: 1, rows: 1 } },
  { id: 'f', cell: { column: 3, row: 3 }, span: { columns: 3, rows: 1 } }
];

/** The widths, in cells, of the parts shown in the box of parts. */
const trayParts = [1, 2, 1, 3, 1, 2];

const chartBars = ['40%', '70%', '55%', '90%', '65%'];
