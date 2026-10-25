import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onSettled, Show } from 'solid-js';
import styles from './App.module.css';
import type { RenderSettings } from './gpu/renderer';
import { createCloudStudio, type ScreenPoint } from './scene/createCloudStudio';
import { createSketchInput, dragFrameHandle } from './ui/createSketchInput';
import { SelectionFrame } from './ui/SelectionFrame';
import { SettingsPanel } from './ui/SettingsPanel';

/** Starting values of the settings panel. */
const DEFAULT_SETTINGS: RenderSettings = {
  bounces: 32,
  density: 1,
  sunElevation: 28,
  sunAzimuth: 105,
  resolution: 0.75
};

/**
 * Sketch Clouds: outline a shape over the sky and a cumulus cloud fills it. Light bounces through
 * the clouds into a per-cloud light cache refined on the GPU, so moving the camera stays clean.
 */
export default function App() {
  let canvas!: HTMLCanvasElement;

  const [surface, setSurface] = createSignal<HTMLDivElement>();
  const [settings, setSettings] = createSignal(DEFAULT_SETTINGS);
  const [stroke, setStroke] = createSignal<ScreenPoint[]>();
  // The closed outline flashes as a translucent fill while its cloud starts to grow.
  const [released, setReleased] = createSignal<ScreenPoint[]>();
  const size = createElementSize(surface);
  const studio = createCloudStudio(settings, () => ({
    width: Math.max(1, size.width ?? 1),
    height: Math.max(1, size.height ?? 1)
  }));
  createSketchInput(surface, studio, setStroke, setReleased);
  onSettled(() => studio.start(canvas));

  return (
    <div class={styles.root}>
      <div ref={setSurface} class={styles.surface}>
        <canvas ref={canvas} class={styles.canvas} />
        <svg class={styles.overlay}>
          <Show when={released()} keyed>
            {(points) => (
              <polygon class={styles.released} points={points.map((point) => `${point.x},${point.y}`).join(' ')} />
            )}
          </Show>
          <Show when={stroke()}>
            {(points) => (
              <polyline
                class={styles.stroke}
                points={points()
                  .map((point) => `${point.x},${point.y}`)
                  .join(' ')}
              />
            )}
          </Show>
        </svg>
        <Show when={studio.selection()}>
          {(frame) => (
            <SelectionFrame frame={frame()} onHandleDown={(handle, event) => dragFrameHandle(studio, handle, event)} />
          )}
        </Show>
      </div>

      <nav class={styles.toolbar} aria-label="View">
        <div class={styles.segmented}>
          <For
            each={
              [
                { id: 'side', label: 'Side view' },
                { id: 'top', label: 'Top view' }
              ] as const
            }
          >
            {(option) => (
              <button
                type="button"
                aria-pressed={studio.view() === option.id ? 'true' : 'false'}
                onClick={() => studio.showView(option.id)}
              >
                {option.label}
              </button>
            )}
          </For>
        </div>
        <button
          type="button"
          aria-pressed={studio.debug() ? 'true' : 'false'}
          title="Show how the clouds are built: occupied density blocks and the lobes carved into their surface"
          onClick={() => studio.setDebug((on) => !on)}
        >
          Debug
        </button>
        <button type="button" disabled={!studio.selection()} onClick={() => studio.deleteSelected()}>
          Delete
        </button>
        <button type="button" onClick={() => studio.clear()}>
          Clear
        </button>
      </nav>

      <SettingsPanel
        settings={settings()}
        stats={studio.stats()}
        onChange={(key, value) => setSettings((previous) => ({ ...previous, [key]: value }))}
      />

      <p class={styles.hint}>
        Draw an outline or a line to grow a cloud · click a cloud to select, drag its frame to stretch · right-drag or
        two fingers to orbit · middle-drag to pan · wheel or pinch to zoom
      </p>

      <Show when={studio.notice()}>{(message) => <p class={styles.notice}>{message()}</p>}</Show>

      <Show when={studio.failure()}>
        {(message) => (
          <div class={styles.unsupported} role="alert">
            <h1>WebGPU is needed</h1>
            <p>{message()}</p>
            <p>Open this page in a recent Chrome, Edge or Safari with WebGPU enabled.</p>
          </div>
        )}
      </Show>
    </div>
  );
}
