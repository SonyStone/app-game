import type { PressureCurve } from '@app-game/paint-core/pressureCurve';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { ok } from 'neverthrow';
import { createMemo, createSignal } from 'solid-js';
import { createBrushSettingsEditor, createBrushTools } from '../../features/brush';
import {
  type BrushPreset,
  builtInPresets,
  createBrushLibrary,
  type PreviewAttachment
} from '../../features/brush-library';
import type { ColorWheelSettings } from '../../features/color-wheel';
import type { CoolorusSettings } from '../../features/coolorus-wheel';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import { createSymmetry } from '../../features/symmetry';
import { engineError, type PaintError } from '../../shared/errors';
import { fourLayers, seededDocument } from '../../shared/seededLayers';
import { createLegoServices } from './LegoServices';

/**
 * One in-memory catalogue scope, shared by all specimens: the real `createLegoServices` over real brush tools, a
 * seeded four-layer drawing and the real operator set, property registry and brush settings editor, with colors,
 * wheel settings and developer switches kept in memory. Never reads or writes user storage.
 */
export function createCatalogueFixture() {
  const [penCurve, setPenCurve] = createSignal<PressureCurve>(samplePenCurve);
  const library = createBrushLibrary({});
  const presets: BrushPreset[] = Array.from({ length: 64 }, (_, index) => ({
    ...builtInPresets[index % builtInPresets.length]!,
    id: `catalogue:${index}`,
    name: `Sample ${index + 1}`,
    resourceIds: []
  }));
  const catalogueLibrary = {
    ...library,
    presets: () => presets,
    find: (id: string) => presets.find((preset) => preset.id === id) ?? library.find(id),
    load: async (id: string) => presets.find((preset) => preset.id === id) ?? library.find(id)
  };
  const tools = createBrushTools({
    library: catalogueLibrary,
    storage: { readState: async () => undefined, writeState: () => {} }
  });
  const [recent, setRecent] = createSignal<readonly string[]>([
    '#c4463a',
    '#3d6a8c',
    '#e6b93d',
    '#40816b',
    '#72567b',
    '#e9ded0'
  ]);
  const [settings, setSettings] = createSignal<ColorWheelSettings>({
    picker: 'wheel',
    harmony: 'none',
    mask: 'none',
    maskAngle: 0,
    customMask: []
  });
  const [coolorus, setCoolorus] = createSignal<CoolorusSettings>({ hues: 'ryb', lockLightness: false });
  const drawing = seededDocument(fourLayers);
  const [state] = createSignal(drawing.state());
  const engineState = createMemo(() => ({ ...state(), canUndo: true, canRedo: false }));
  const [error, setError] = createSignal<PaintError>();
  const setColor = (next: string) => {
    tools.updateBrush({ color: next });
  };
  const recentColors = {
    colors: recent,
    remember: (hex: string) => {
      setRecent((colors) => [hex, ...colors.filter((entry) => entry !== hex)].slice(0, 12));
    },
    paint: () => {},
    last: (current: string, count: number) => recent().filter((entry) => entry !== current).slice(0, count)
  };
  const ready = createMemo(() => true);
  const off = createMemo(() => false);
  const quickShape = createMemo(() => ({ enabled: true, delay: 500 }));
  const calibration = createMemo(() => ({ curve: penCurve(), date: '', userAgent: '' }));
  const cameraState = createMemo(() => ({ x: 0, y: 0, zoom: 1.5, angle: Math.PI / 12, mirrored: false }));
  const brushSettings = createBrushSettingsEditor({
    tools,
    brush: tools.brush,
    library: catalogueLibrary,
    engine: { putResources: async () => ok(undefined) }
  });
  const context = {
    brushSettings,
    ready,
    tool: tools.tool,
    tools,
    engine: { state: engineState, canEdit: ready },
    selection: {
      drawing: off,
      selected: off,
      selectAll: async () => ok(undefined),
      clear: async () => ok(undefined),
      invert: async () => ok(undefined),
      finish: () => {},
      feather: async () => ok(undefined),
      cancel: () => {},
      setTool: () => {},
      setMode: () => 'replace',
      updateWand: () => {}
    },
    camera: {
      camera: cameraState,
      zoomBy: () => {},
      resetZoom: () => {},
      resetRotation: () => {},
      toggleMirror: () => {},
      reset: () => {},
      navigate: () => {},
      present: () => {},
      navigation: { close: () => {} }
    },
    symmetry: createSymmetry({ features: () => undefined, canUpdate: ready, send: () => {} }),
    frames: { canUpdate: ready,
      add: () => undefined, activate: () => false, rename: () => false, resize: () => false, remove: () => false, goTo: () => {}
    },
    drawingFolder: { supported: false, save: async () => {}, open: async () => {}, unlink: () => {}, allow: async () => {} },
    canUpdateSymmetry: () => true,
    mixer: { cancelPick: () => {}, command: async () => undefined, pick: () => {}, available: off },
    colorPicker: { cancel: () => {}, arm: () => true, settings: { update: () => {} } },
    layerPicker: { cancel: () => {}, toggle: () => {} },
    fill: { update: () => {} },
    gradient: { fillSelection: () => ({ status: 'noop', reason: 'There is no selection to fill.' }), update: () => {} },
    pictures: {
      open: async () => ({ status: 'noop', reason: 'The catalog preview has no drawing.' }),
      close: () => {},
      front: createMemo(() => undefined),
      exported: () => undefined,
      copy: undefined,
      share: async () => {},
      canShare: () => false
    },
    placeImage: async () => ({ status: 'noop', reason: 'The catalog preview has no drawing.' }),
    transform: {
      setBox: () => {}, setSettings: () => {}, flip: () => {}, rotate: () => {},
      distort: () => {}, warp: () => {}, warpGrid: () => {},
      active: off, end: async () => undefined, stamp: async () => undefined, cancelAndWait: async () => undefined, reset: () => {} },
    localUndo: {
      open: () => false, apply: async () => undefined, cancelAndWait: async () => undefined,
      update: () => undefined, setDepth: () => {}
    },
    fullscreen: { shown: true, isActive: () => false, props: { disabled: false, onClick: () => {} } },
    recentColors,
    recentPresets: { recent: () => presets.slice(0, 6).map((preset) => preset.id) },
    windows: { toggle: () => {}, open: () => {}, close: () => {} },
    pressureCalibration: {
      calibration,
      save: setPenCurve,
      reset: () => setPenCurve(samplePenCurve)
    },
    quickShape: { settings: quickShape, update: () => {}, cancel: () => {} },
    developer: inMemoryDeveloperSettings(),
    viewOptions: { update: () => {} },
    library: catalogueLibrary,
    chooseTool: tools.chooseTool,
    setClear: (on = !tools.paintsClear()) => tools.setClear(on),
    chooseLocalUndo: () => {},
    toggleTransform: async () => undefined,
    choosePreset: async (id: string, slot: 'brush' | 'eraser' = 'brush') => {
      tools.selectPreset(id, slot);
      return ok(undefined);
    },
    usePreset: async () => ok(undefined),
    loadColor: setColor,
    setColor,
    toggleTool: () => true,
    operate: async () => ({ status: 'refused', code: 'disabled', reason: 'The catalog preview has no editable drawing.' }),
    selectionAction: async () => ({ status: 'refused', code: 'disabled', reason: 'The catalog preview has no editable drawing.' }),
    selectionTool: () => undefined
  } satisfies PaintOperatorSession;

  const operators = createOperatorDispatcher(context, createOperatorRegistry(createPaintOperators()), {
    onError: (cause) => setError(engineError('failed', errorMessage(cause), cause))
  });
  const services = createLegoServices({
    host: {
      windows: { isOpen: () => false },
      pressureCalibration: { calibration },
      penPressure: { marker: () => undefined, measured: () => [] }
    },
    document: {
      ready,
      engine: { state: engineState, maskView: createMemo(() => ({ overlay: false, paint: 'reveal' as const })) }
    },
    tools: {
      tool: tools.tool,
      usePreset: context.usePreset,
      recentColors,
      coolorus: {
        settings: coolorus,
        update: (patch) => {
          setCoolorus((current) => ({ ...current, ...patch }));
        }
      },
      colorWheel: {
        settings,
        update: (patch) => {
          setSettings((current) => ({ ...current, ...patch }));
        }
      },
      brushTools: tools,
      library: catalogueLibrary,
      quickShape: context.quickShape,
      layerPicker: { armed: off, find: async () => ok([]) },
      colorPicker: { armed: off, sampleAt: async () => ok({ color: null }) },
      recentPresets: { recent: () => presets.slice(0, 6).map((preset) => preset.id) }
    },
    canvas: {
      transform: context.transform
    },
    commands: {
      operators,
      properties: createPaintProperties(context, { state })
    }
  });

  return { services, tools, brushSettings, presets, error, library: catalogueLibrary };
}

/** Developer switches at their defaults, kept in memory. */
function inMemoryDeveloperSettings(): PaintOperatorSession['developer'] {
  const [faceMode, setFaceMode] = createSignal<ReturnType<PaintOperatorSession['developer']['faceMode']>>('dom');
  const [pointerDebug, setPointerDebug] = createSignal(false);
  const [debug, setDebug] = createSignal(false);
  const [liveTail, setLiveTail] = createSignal(true);
  const [adaptiveQuality, setAdaptiveQuality] = createSignal(true);
  const [showPenCursor, setShowPenCursor] = createSignal(false);
  const [predictStrokes, setPredictStrokes] = createSignal(false);
  const [inkTrail, setInkTrail] = createSignal(false);
  const [warmGpu, setWarmGpu] = createSignal(true);
  const [performanceMonitor, setPerformanceMonitor] = createSignal(false);
  const [rawReceived, setRawReceived] = createSignal(false);
  return {
    faceMode,
    setFaceMode,
    pointerDebug,
    setPointerDebug,
    debug,
    setDebug,
    liveTail,
    setLiveTail,
    adaptiveQuality,
    setAdaptiveQuality,
    showPenCursor,
    setShowPenCursor,
    predictStrokes,
    setPredictStrokes,
    inkTrail,
    setInkTrail,
    warmGpu,
    setWarmGpu,
    performanceMonitor,
    setPerformanceMonitor,
    rawReceived,
    markRawReceived: () => setRawReceived(true)
  };
}

/** Stable gallery sample provider. Paints a simple curve and never starts a PaintSession, worker, or cache write. */
export const attachCataloguePreview: NonNullable<Parameters<typeof PreviewAttachment>[0]['value']> = (canvas) => ({
  update(configuration) {
    canvas.width = configuration.width;
    canvas.height = configuration.height;
    const context = canvas.getContext('2d');
    if (context) {
      context.fillStyle = configuration.background;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.strokeStyle = configuration.kind === 'brush' ? (configuration.brush.color ?? '#444444') : '#444444';
      context.lineWidth = Math.max(2, canvas.height * 0.12);
      context.lineCap = 'round';
      context.beginPath();
      context.moveTo(canvas.width * 0.12, canvas.height * 0.65);
      context.bezierCurveTo(
        canvas.width * 0.35,
        0,
        canvas.width * 0.65,
        canvas.height,
        canvas.width * 0.88,
        canvas.height * 0.35
      );
      context.stroke();
    }

    canvas.dataset.previewState = 'ready';
  },
  pause() {},
  dispose() {}
});

/** A pen curve of four points, a light hand's: firmer low pressure, a soft top. */
const samplePenCurve: PressureCurve = {
  points: [
    { x: 0.04, y: 0 },
    { x: 0.3, y: 0.42 },
    { x: 0.62, y: 0.8 },
    { x: 0.92, y: 1 }
  ]
};
