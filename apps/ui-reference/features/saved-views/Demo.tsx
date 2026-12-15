import { createSignal, For, onCleanup } from 'solid-js';
import { createDocumentRenderer } from '../../src/gpu/document/documentRenderer';
import { GpuView } from '../../src/gpu/GpuView';
import { createViewStrip } from './createViewStrip';
import styles from './Demo.module.css';
import { easeFlight, planFlight, type Camera } from './planFlight';

/** GPU document camera with bookmarks, timed visits and continuous route scrubbing. */
export default function Demo() {
  const overview: Camera = { x: 0, y: 0, zoom: 1.6, rotation: 0 };
  const [camera, setCamera] = createSignal(overview);
  const [stops, setStops] = createSignal<Camera[]>([
    { x: -0.95, y: -0.4, zoom: 0.6, rotation: -0.08 },
    { x: 0, y: 0.35, zoom: 0.65, rotation: 0 },
    { x: 0.95, y: -0.3, zoom: 0.55, rotation: 0.1 }
  ]);
  const [status, setStatus] = createSignal('Save this overview, then visit a detail');
  let frame = 0;
  const stop = () => cancelAnimationFrame(frame);
  const { strip, thumbnail, position, scrubbing } = createViewStrip({
    stops,
    interpolate: (from, to, fraction) => planFlight(from, to).at(fraction),
    onScrub: (value, at) => {
      stop();
      setCamera(value);
      setStatus(`Route ${(at + 1).toFixed(2)}`);
    },
    onVisit: (value, index) => {
      stop();
      const flight = planFlight(camera(), value);
      setStatus(`Flying to view ${index + 1}`);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setCamera(value);
        setStatus(`View ${index + 1}`);
        return;
      }

      const start = performance.now();
      const tick = (now: number) => {
        const progress = Math.min(1, (now - start) / flight.duration);
        setCamera(flight.at(easeFlight(progress)));
        if (progress < 1) {
          frame = requestAnimationFrame(tick);
        } else {
          setStatus(`View ${index + 1}`);
        }
      };
      frame = requestAnimationFrame(tick);
    }
  });
  onCleanup(stop);

  function save() {
    const view = { ...camera() };
    setStops((list) => [...list.slice(0, 3), view]);
    setStatus('Saved view 4');
  }

  return (
    <div class={styles.root}>
      <header>
        <button type="button" data-part="save" aria-label="Save view" onClick={save}>
          +
        </button>
      </header>
      <div class={styles.viewport} data-part="viewport">
        <div class={styles.scene} data-part="camera">
          <GpuView
            class={styles.gpu}
            renderer={createDocumentRenderer}
            state={() => {
              const current = camera();
              const angle = -current.rotation;
              const x = (-current.x * 144) / current.zoom;
              const y = (-current.y * 144) / current.zoom;
              return {
                x: Math.cos(angle) * x - Math.sin(angle) * y,
                y: Math.sin(angle) * x + Math.cos(angle) * y,
                scale: 1 / current.zoom,
                rotation: angle,
                centered: true,
                pages: [-1, 0, 1].map((page) => ({ x: page * 138 - 60, y: -88, width: 120, height: 176 }))
              };
            }}
          />
        </div>
        <span class={styles.crosshair} aria-hidden="true">
          +
        </span>
      </div>
      <output data-hint data-part="status" aria-live="polite">
        {status()}
      </output>
      <div
        {...strip}
        class={styles.strip}
        data-part="strip"
        data-scrubbing={scrubbing() ? '' : undefined}
        role="group"
        aria-label="Saved views"
      >
        <For each={stops()}>
          {(view, index) => (
            <button
              {...thumbnail(index())}
              type="button"
              data-part={`view-${index() + 1}`}
              aria-label={`Visit view ${index() + 1}`}
              aria-pressed={Math.round(position()) === index() ? 'true' : 'false'}
            >
              <span class={styles.mini} data-part="thumbnail" aria-hidden="true">
                <span class={styles.miniCamera} style={{ transform: cameraTransform(view, 38) }}>
                  <For each={[-1, 0, 1]}>
                    {(page) => (
                      <i style={{ left: `${page * 36}px` }}>
                        <b />
                        <b />
                        <b />
                      </i>
                    )}
                  </For>
                </span>
              </span>
            </button>
          )}
        </For>
      </div>
      <p data-hint>Click to fly · Drag to scrub · Touch to scroll</p>
    </div>
  );
}

function cameraTransform(camera: Camera, unit: number) {
  return `rotate(${-camera.rotation}rad) scale(${1 / camera.zoom}) translate(${-camera.x * unit}px, ${-camera.y * unit}px)`;
}
