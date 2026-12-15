import { makeEventListener } from '@solid-primitives/event-listener';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createPaperRenderer, dabStroke } from '../../src/gpu/paper/paper';

import { createCurvePoints } from './createCurvePoints';
import styles from './Demo.module.css';

/** Pressure graph with screen-sized targets and a live pressure-sensitive test strip. */
export default function Demo() {
  const { curve, map, reset, insert, move, remove } = createCurvePoints();
  let graph!: HTMLDivElement;
  let strip!: HTMLDivElement;
  const [active, setActive] = createSignal(0);
  const [removing, setRemoving] = createSignal(false);
  const [marker, setMarker] = createSignal<number>();
  const [ink, setInk] = createSignal<{ x: number; y: number; raw: number }[]>([]);
  const [samples, setSamples] = createSignal<number[]>([]);
  let drag: { index: number; id: number } | undefined;
  let drawing: number | undefined;
  let lastTap: { index: number; time: number; x: number; y: number } | undefined;
  const path = createMemo(() => {
    curve();
    return Array.from({ length: 101 }, (_, i) => `${i ? 'L' : 'M'}${i},${100 - map(i / 100) * 100}`).join(' ');
  });
  const histogram = createMemo(() => {
    const counts = Array<number>(24).fill(0);
    for (const raw of samples()) {
      counts[Math.min(23, Math.floor(raw * 24))]!++;
    }
    const peak = Math.max(1, ...counts);
    return counts.map((count) => count / peak);
  });
  const locate = (event: PointerEvent) => {
    const box = graph.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: 1 - (event.clientY - box.top) / box.height };
  };
  const finish = (event: PointerEvent, cancel = false) => {
    if (drag?.id === event.pointerId) {
      if (!cancel && removing()) {
        remove(drag.index);
        setActive(0);
      }
      drag = undefined;
      setRemoving(false);
    }
    if (drawing === event.pointerId) {
      drawing = undefined;
      setMarker(undefined);
    }
  };
  makeEventListener(window, 'pointermove', (event) => {
    if (drag?.id === event.pointerId) {
      const raw = locate(event);
      const box = graph.getBoundingClientRect();
      const inner = drag.index > 0 && drag.index < curve().points.length - 1;
      const outside =
        inner &&
        (raw.x * box.width < -24 ||
          raw.x * box.width > box.width + 24 ||
          raw.y * box.height < -24 ||
          raw.y * box.height > box.height + 24);
      setRemoving(outside);
      if (!outside) {
        move(drag.index, raw);
      }
    }
    if (drawing === event.pointerId) {
      record(event);
    }
  });
  makeEventListener(window, 'pointerup', (event) => finish(event));
  makeEventListener(window, 'pointercancel', (event) => finish(event, true));
  makeEventListener(window, 'blur', () => {
    drag = undefined;
    drawing = undefined;
    setMarker(undefined);
    setRemoving(false);
  });
  onCleanup(() => {
    drag = undefined;
    drawing = undefined;
    lastTap = undefined;
  });

  return (
    <div class={styles.root}>
      <header data-hint>
        <button
          data-part="reset"
          onClick={() => {
            reset();
            setInk([]);
            setSamples([]);
            setActive(0);
            lastTap = undefined;
          }}
        >
          Reset
        </button>
      </header>
      <div class={styles.chart}>
        <span data-hint class={styles.output}>
          Output ↑
        </span>
        <div
          ref={(element) => {
            graph = element;
          }}
          class={styles.graph}
          data-part="graph"
          role="group"
          aria-label="Pressure curve"
          onPointerDown={(event) => {
            if (drag || event.button !== 0) {
              return;
            }
            const raw = locate(event);
            const box = graph.getBoundingClientRect();
            const nearest = curve()
              .points.map((point, index) => ({
                index,
                distance: Math.hypot((point.x - raw.x) * box.width, (point.y - raw.y) * box.height)
              }))
              .sort((a, b) => a.distance - b.distance)[0]!;
            let index: number | undefined;
            if (nearest.distance <= 22) {
              index = nearest.index;
              if (
                lastTap?.index === index &&
                event.timeStamp - lastTap.time < 350 &&
                Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 12
              ) {
                remove(index);
                lastTap = undefined;
                setActive(0);
                event.preventDefault();
                return;
              }
              lastTap = { index, time: event.timeStamp, x: event.clientX, y: event.clientY };
            } else if (Math.abs(raw.y - map(raw.x)) * box.height <= 18) {
              index = insert(raw.x);
              lastTap = undefined;
            }
            if (index !== undefined) {
              event.preventDefault();
              drag = { index, id: event.pointerId };
              setActive(index);
              graph.querySelectorAll<HTMLButtonElement>('button')[index]?.focus();
            }
          }}
        >
          <svg class={styles.plot} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <g data-part="histogram">
              <For each={histogram()}>
                {(share, i) => <rect x={(i() * 100) / 24} y={100 - share * 85} width={3.6} height={share * 85} />}
              </For>
            </g>
            <path class={styles.identity} d="M0 100L100 0" />
            <path data-part="curve" class={styles.curve} d={path()} />
          </svg>
          <For each={curve().points} keyed={false}>
            {(point, index) => (
              <button
                data-part="point"
                class={styles.point}
                data-removing={active() === index && removing() ? 'true' : undefined}
                style={{ left: `${point().x * 100}%`, top: `${100 - point().y * 100}%` }}
                aria-label={`Point ${index + 1}: input ${Math.round(point().x * 100)}%, output ${Math.round(point().y * 100)}%`}
                aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Delete Backspace"
                onFocus={() => setActive(index)}
                onKeyDown={(event) => {
                  const step = event.shiftKey ? 0.1 : 0.01;
                  const offset = {
                    ArrowLeft: [-step, 0],
                    ArrowRight: [step, 0],
                    ArrowUp: [0, step],
                    ArrowDown: [0, -step]
                  }[event.key];
                  if (offset) {
                    event.preventDefault();
                    move(index, { x: point().x + offset[0]!, y: point().y + offset[1]! });
                  } else if (event.key === 'Delete' || event.key === 'Backspace') {
                    event.preventDefault();
                    remove(index);
                    graph.querySelector<HTMLButtonElement>('button')?.focus();
                  }
                }}
              >
                <i />
              </button>
            )}
          </For>
          <Show when={marker() !== undefined}>
            <i
              data-part="marker"
              class={styles.marker}
              style={{ left: `${(marker() ?? 0) * 100}%`, top: `${100 - map(marker() ?? 0) * 100}%` }}
            />
          </Show>
        </div>
        <span data-hint class={styles.input}>
          Raw pressure →
        </span>
      </div>
      <output data-hint data-part="readout">
        {removing()
          ? 'Release to remove'
          : marker() !== undefined
            ? `Pen ${Math.round(marker()! * 100)}% → output ${Math.round(map(marker()!) * 100)}%`
            : `${curve().points.length} points · tap curve to add`}
      </output>
      <div
        ref={(element) => {
          strip = element;
        }}
        data-part="test-strip"
        class={styles.strip}
        role="img"
        aria-label="Draw here to test pressure"
        onPointerDown={(event) => {
          if (drawing !== undefined || event.button !== 0) {
            return;
          }
          event.preventDefault();
          drawing = event.pointerId;
          setInk([]);
          record(event);
        }}
      >
        <GpuView
          class={styles.paint}
          renderer={createPaperRenderer}
          state={() => ({
            width: 300,
            height: 60,
            dabs: dabStroke(
              ink().length
                ? ink().map((p) => ({ ...p, pressure: map(p.raw) }))
                : Array.from({ length: 101 }, (_, i) => ({
                    x: 20 + i * 2.6,
                    y: 30 + Math.sin(i / 20) * 5,
                    pressure: map(Math.sin((i / 100) * Math.PI))
                  })),
              24,
              [0.18, 0.32, 0.4],
              0.4
            )
          })}
        />
      </div>
      <p data-hint>
        Drag points · double-tap to remove
        <br />
        Arrows 1% · Shift 10% · Delete
      </p>
    </div>
  );

  function record(event: PointerEvent) {
    const box = strip.getBoundingClientRect();
    const raw = event.pointerType === 'pen' ? Math.max(0, Math.min(1, event.pressure)) : 0.5;
    setMarker(raw);
    setSamples((all) => [...all.slice(-511), raw]);
    setInk((all) => [
      ...all.slice(-255),
      { x: ((event.clientX - box.left) / box.width) * 300, y: ((event.clientY - box.top) / box.height) * 60, raw }
    ]);
  }
}
