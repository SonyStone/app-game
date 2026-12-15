import { makeEventListener } from '@solid-primitives/event-listener';
import { For, createMemo, createSignal } from 'solid-js';
import { Ants } from './Ants';
import styles from './Demo.module.css';
import { combineSelection, selectionRings, type Point, type SelectionOperation } from './selection';

/** Drag selections over a neutral picture; Shift adds, Alt subtracts, and the wheel zooms. */
export default function Demo() {
  let surface!: SVGSVGElement;
  let pointerId: number | undefined;
  const [mask, setMask] = createSignal(new Uint8Array(200 * 200));
  const [draft, setDraft] = createSignal<SelectionOperation>();
  const [zoom, setZoom] = createSignal(1);
  const rings = createMemo(() => {
    const pending = draft();
    return selectionRings(pending ? combineSelection(mask(), pending) : mask());
  });
  const point = (event: PointerEvent): Point => {
    const box = surface.getBoundingClientRect();
    return {
      x: (((event.clientX - box.left) / box.width) * 100 - 50) / zoom() + 50,
      y: (((event.clientY - box.top) / box.height) * 100 - 50) / zoom() + 50
    };
  };
  const end = (event: PointerEvent, commit: boolean) => {
    if (event.pointerId !== pointerId) {
      return;
    }
    const pending = draft();
    if (commit && pending) {
      setMask(combineSelection(mask(), { ...pending, to: point(event) }));
    }
    setDraft(undefined);
    pointerId = undefined;
  };
  makeEventListener(window, 'pointermove', (event) => {
    if (event.pointerId === pointerId) {
      setDraft((current) => current && { ...current, to: point(event) });
    }
  });
  makeEventListener(window, 'pointerup', (event) => end(event, true));
  makeEventListener(window, 'pointercancel', (event) => end(event, false));

  return (
    <div class={styles.root}>
      <div class={styles.picture} style={{ transform: `scale(${zoom()})` }} />
      <svg
        ref={(element) => {
          surface = element;
        }}
        data-part="canvas"
        class={styles.canvas}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        tabindex={0}
        role="application"
        aria-label="Selection picture. Drag a rectangle; Shift adds an ellipse, Alt subtracts an ellipse. Wheel zooms. Escape clears."
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || pointerId !== undefined) {
            return;
          }
          event.preventDefault();
          surface.focus();
          pointerId = event.pointerId;
          const from = point(event);
          setDraft({
            from,
            to: from,
            shape: event.shiftKey || event.altKey ? 'ellipse' : 'rectangle',
            mode: event.altKey ? 'subtract' : event.shiftKey ? 'add' : 'replace'
          });
        }}
        onWheel={(event) => {
          event.preventDefault();
          setZoom((value) => Math.max(1, Math.min(2, value * Math.exp(-event.deltaY * 0.002))));
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            pointerId = undefined;
            setDraft(undefined);
            setMask(new Uint8Array(200 * 200));
          }
          if (event.key === '+' || event.key === '=') {
            setZoom((value) => Math.min(2, value + 0.25));
          }
          if (event.key === '-') {
            setZoom((value) => Math.max(1, value - 0.25));
          }
        }}
      >
        <g data-part="selection" transform={`translate(50 50) scale(${zoom()}) translate(-50 -50)`}>
          <For each={rings()}>{(ring) => <Ants d={`M ${ring.map((p) => `${p.x},${p.y}`).join(' ')} Z`} />}</For>
        </g>
      </svg>
      <p data-hint>Drag · Shift adds ellipse · Alt subtracts · Wheel or + / − zooms · Esc clears</p>
    </div>
  );
}
