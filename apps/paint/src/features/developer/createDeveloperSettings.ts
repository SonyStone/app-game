import { createSignal } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { jsonSetting, settingsKeys, settingsStore, textSetting } from '../../shared/settings/settingsStore';

/**
 * Developer switches. The pen latency switches (prediction, ink trail, GPU warm-up) are remembered on this device,
 * so each device keeps what was chosen on it; missing or invalid stored values take their defaults, and storage
 * failures keep the choices for this session. The other switches last for this session; a reload restores their
 * defaults. The engine receives the wireframe, live tail and adaptive quality switches; the canvas input reads the pen
 * cursor and pen latency switches; the performance monitor starts enabled when the URL has a `performance` query
 * parameter.
 *
 * Device state outside the operator and intent system: the Developer panel writes it directly, never into undo
 * history, an intent tape or a replay; the `developer.*` operators are shortcuts over the same setters.
 */
export function createDeveloperSettings() {
  const [faceMode, setFaceMode] = createSignal<FaceMode>(settingsStore.read(faceModeSetting));
  const [pointerDebug, setPointerDebug] = createSignal(false);
  const [debug, setDebug] = createSignal(false);
  const [liveTail, setLiveTail] = createSignal(true);
  const [adaptiveQuality, setAdaptiveQuality] = createSignal(true);
  const [showPenCursor, setShowPenCursor] = createSignal(false);
  const latency = createTransactionalStore(settingsStore.read(penLatency));
  const [rawReceived, setRawReceived] = createSignal(false);
  const [performanceMonitor, setPerformanceMonitor] = createSignal(
    new URL(location.href).searchParams.has('performance')
  );
  const readLatency = <K extends keyof PenLatency>(key: K) =>
    latency.read((s) => s[key]);
  /** Changes pen latency switches and remembers them. */
  const rememberLatency = (patch: Partial<PenLatency>) => {
    latency.transact((draft) => {
      Object.assign(draft, patch);
    });
    settingsStore.write(penLatency, latency.peek((s) => s));
  };

  return {
    faceMode,
    setFaceMode(value: FaceMode) {
      setFaceMode(value);
      settingsStore.write(faceModeSetting, value);
    },
    /** Show contact and hover locations over both the board and its controls until reload. */
    pointerDebug,
    setPointerDebug,
    /** Canvas wireframe with tile, page and cache statistics, and the palm rejection zone with ignored touches. */
    debug,
    setDebug,
    /** Disposable preview of the stroke between the last sample and the pen. */
    liveTail,
    setLiveTail,
    /** Brushes may paint at the canvas level of detail to reduce work; on by default. */
    adaptiveQuality,
    setAdaptiveQuality,
    /** Keeps the pen cursor visible while drawing. */
    showPenCursor,
    setShowPenCursor,
    /**
     * Strokes run ahead along the points the browser predicts for the pen; off by default, since the line overshoots
     * where the pen stops sharply. Remembered on this device.
     */
    predictStrokes: () => readLatency('predict'),
    setPredictStrokes: (predict: boolean) => rememberLatency({ predict }),
    /** The browser's compositor extends strokes to the pen between engine frames; off by default. Remembered. */
    inkTrail: () => readLatency('inkTrail'),
    setInkTrail: (inkTrail: boolean) => rememberLatency({ inkTrail }),
    /** A hovering pen keeps the GPU clock up for the coming stroke; on by default. Remembered. */
    warmGpu: () => readLatency('warmGpu'),
    setWarmGpu: (warmGpu: boolean) => rememberLatency({ warmGpu }),
    /** Frame-cost panel and reports of the drawing engine's frames. */
    performanceMonitor,
    setPerformanceMonitor,
    /** Raw pen updates have been received, not merely supported. */
    rawReceived,
    markRawReceived: () => setRawReceived(true)
  };
}

/** Developer switches and their setters. */
export type DeveloperSettings = ReturnType<typeof createDeveloperSettings>;

/** The pen latency switches as stored. */
type PenLatency = { predict: boolean; inkTrail: boolean; warmGpu: boolean };

/** The pen latency switches before they are changed on a device. */
const defaultPenLatency: PenLatency = { predict: false, inkTrail: false, warmGpu: true };

function readPenLatency(parsed: unknown): PenLatency {
  const stored = parsed as Partial<Record<keyof PenLatency, unknown>>;
  return {
    predict: typeof stored.predict === 'boolean' ? stored.predict : defaultPenLatency.predict,
    inkTrail: typeof stored.inkTrail === 'boolean' ? stored.inkTrail : defaultPenLatency.inkTrail,
    warmGpu: typeof stored.warmGpu === 'boolean' ? stored.warmGpu : defaultPenLatency.warmGpu
  };
}

/** Device-local LEGO part presentation preference. */
export type FaceMode = 'dom' | 'gpu-canvas' | 'gpu-overlay';

const penLatency = jsonSetting(settingsKeys.prefs.penLatency, defaultPenLatency, readPenLatency);

const faceModeSetting = textSetting<FaceMode>(
  settingsKeys.prefs.faceMode,
  'dom',
  (raw) => (raw === 'gpu-canvas' || raw === 'gpu-overlay' ? raw : 'dom'),
  (value) => value
);
