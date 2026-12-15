import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onCleanup } from 'solid-js';
import { boxHandles, createTransformBox, hitTransformBox, type Point, type TransformBox } from './createTransformBox';
import styles from './Demo.module.css';

/** Flat SVG shapes with a screen-sized transform overlay and one commit per completed gesture. */
export default function Demo() {
  const initial = [
    { x: 115, y: 112, width: 80, height: 58, angle: 0 },
    { x: 224, y: 158, width: 50, height: 44, angle: 0 }
  ];
  const [shapes, setShapes] = createSignal(initial);
  const [selected, setSelected] = createSignal(0);
  const [commits, setCommits] = createSignal(0);
  const { box, active, select, begin, move, end, cancel } = createTransformBox({
    initial: initial[0]!,
    onCommit: (after) => {
      setShapes((items) => items.map((item, index) => (index === selected() ? after : item)));
      setCommits((count) => count + 1);
    }
  });
  const [element, setElement] = createSignal<SVGSVGElement>();
  const size = createElementSize(element);
  let svg!: SVGSVGElement;
  let cancelButton!: HTMLButtonElement;
  let pointer: number | undefined;
  const zoom = () => Math.min((size.width ?? 300) / 300, (size.height ?? 230) / 230);
  const point = (event: PointerEvent): Point => {
    const rect = svg.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - (rect.width - 300 * zoom()) / 2) / zoom(),
      y: (event.clientY - rect.top - (rect.height - 230 * zoom()) / 2) / zoom()
    };
  };
  const release = () => {
    const id = pointer;
    pointer = undefined;
    if (id !== undefined && svg.hasPointerCapture(id)) {
      svg.releasePointerCapture(id);
    }
  };
  const abandon = () => {
    cancel();
    release();
  };
  createEventListener(window, 'pointermove', (event) => {
    if (pointer === event.pointerId) {
      move(event.pointerId, point(event), event.shiftKey);
    }
  });
  createEventListener(window, 'pointerup', (event) => {
    if (pointer === event.pointerId) {
      const bounds = cancelButton.getBoundingClientRect();
      if (
        bounds.width > 0 &&
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom
      ) {
        abandon();
        return;
      }
      move(event.pointerId, point(event), event.shiftKey);
      end(event.pointerId);
      release();
    }
  });
  createEventListener(window, 'pointercancel', (event) => {
    if (pointer === event.pointerId) {
      abandon();
    }
  });
  createEventListener(window, 'blur', abandon);
  onCleanup(release);
  const transform = (shape: TransformBox) =>
    `translate(${shape.x} ${shape.y}) rotate(${(shape.angle * 180) / Math.PI})`;

  return (
    <div class={styles.root}>
      <header data-hint>
        <span data-part="saved" aria-live="polite">
          {commits()} saved
        </span>
      </header>
      <svg
        ref={(node) => {
          svg = node;
          setElement(node);
        }}
        viewBox="0 0 300 230"
        preserveAspectRatio="xMidYMid meet"
        data-part="canvas"
        tabindex="0"
        aria-label="Transform canvas. Drag handles. Shift snaps rotation. Escape cancels."
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            abandon();
          }
        }}
        onLostPointerCapture={() => {
          if (pointer !== undefined) {
            abandon();
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || pointer !== undefined) {
            return;
          }
          event.preventDefault();
          svg.focus({ preventScroll: true });
          const at = point(event);
          const hit = hitTransformBox(box(), at, zoom());
          if (hit) {
            begin(event.pointerId, hit, at);
            pointer = event.pointerId;
            try {
              svg.setPointerCapture(pointer);
            } catch {
              /* Scripted pointers have no native capture. */
            }
            return;
          }
          const index = shapes().findIndex((shape) => hitTransformBox(shape, at, zoom()) === 'move');
          if (index >= 0) {
            setSelected(index);
            select(shapes()[index]!);
          }
        }}
      >
        <For each={shapes()}>
          {(shape, index) => (
            <rect
              data-part="shape"
              transform={transform(index() === selected() ? box() : shape)}
              x={-(index() === selected() ? box().width : shape.width) / 2}
              y={-(index() === selected() ? box().height : shape.height) / 2}
              width={index() === selected() ? box().width : shape.width}
              height={index() === selected() ? box().height : shape.height}
              class={styles.shape}
            />
          )}
        </For>
        <g data-part="box" transform={transform(box())} class={styles.outline}>
          <rect x={-box().width / 2} y={-box().height / 2} width={box().width} height={box().height} />
          <path d={`M0 ${-box().height / 2} v${-28 / zoom()}`} />
        </g>
        <For each={boxHandles(box(), zoom())}>
          {(handle) => (
            <rect
              data-part={
                handle.kind === 'rotate'
                  ? 'rotate'
                  : handle.kind === 'se'
                    ? 'handle-se'
                    : handle.kind === 'e'
                      ? 'handle-e'
                      : `handle-${handle.kind}`
              }
              x={handle.at.x - 4 / zoom()}
              y={handle.at.y - 4 / zoom()}
              width={8 / zoom()}
              height={8 / zoom()}
              rx={handle.kind === 'rotate' ? 4 / zoom() : 0}
              class={styles.handle}
            />
          )}
        </For>
      </svg>
      <footer data-hint>
        <span>
          {active() ? 'Preview' : `${Math.round((box().angle * 180) / Math.PI)}°`} · Shift snaps · Esc cancels
        </span>
        <button
          ref={(node) => {
            cancelButton = node;
          }}
          data-part="cancel"
          onPointerDown={abandon}
          onClick={abandon}
        >
          Cancel
        </button>
        <button
          data-part="reset"
          onClick={() => {
            abandon();
            setShapes(initial);
            setSelected(0);
            select(initial[0]!);
            setCommits(0);
          }}
        >
          Reset
        </button>
      </footer>
    </div>
  );
}
