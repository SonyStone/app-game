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
import { hexToHsv, hexToWheel, wheelToHex } from '../../features/color';
import type { CoolorusSettings } from '../../features/coolorus-wheel';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import type { PaintSession } from '../../features/session';
import { createSymmetry } from '../../features/symmetry';
import { engineError, type PaintError } from '../../shared/errors';
import { fourLayers, seededDocument } from '../../shared/seededLayers';
import { createLegoOperators } from './legoOperators';
import { legoPropertyServices, type LegoServices } from './LegoServices';
import { deviceCell } from './options';

/** One in-memory catalogue scope, shared by all specimens. Uses real brush tools; never reads or writes user storage. */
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
  const color = createMemo(() => tools.brush().color);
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
  const [state, setState] = createSignal(drawing.state());
  const [error, setError] = createSignal<PaintError>();
  const setColor = (next: string) => {
    tools.updateBrush({ color: next });
  };
  const remember = (hex: string) => {
    setRecent((colors) => [hex, ...colors.filter((entry) => entry !== hex)].slice(0, 12));
  };
  const edit: PaintOperatorSession['edit'] = (command) => {
    if (command.type === 'layer') {
      drawing.changeLayer(command.action);
      setState(drawing.state());
    } else if (command.type === 'blending') {
      drawing.setLinearBlending(command.linear);
      setState(drawing.state());
    }
  };
  const ready = createMemo(() => true);
  const cameraState = () => ({ x: 0, y: 0, zoom: 1.5, angle: Math.PI / 12, mirrored: false });
  const symmetry = createSymmetry({ restored: () => undefined, canUpdate: ready, send: () => {} });
  const brushSettings = createBrushSettingsEditor({
    tools,
    brush: tools.brush,
    library: catalogueLibrary,
    engine: { putResources: async () => ok(undefined) }
  } as unknown as PaintSession);
  const fakeSession = {
    brushSettings,
    ready,
    tool: tools.tool,
    tools,
    engine: { state: () => ({ ...state(), canUndo: true, canRedo: false }), canEdit: ready },
    selection: {
      isBusy: () => false,
      drawing: () => false,
      action: () => {},
      selectAll: () => {},
      clear: () => {},
      invert: () => {},
      finish: () => {},
      cancel: () => {},
      setTool: () => {}
    },
    edit,
    importFile: async () => {},
    camera: {
      camera: cameraState,
      zoomBy: () => {},
      resetZoom: () => {},
      resetRotation: () => {},
      toggleMirror: () => {},
      reset: () => {},
      navigation: { close: () => {} }
    },
    symmetry,
    mixer: { cancelPick: () => {} },
    colorPicker: { cancel: () => {} },
    images: { place: async () => {} },
    transform: { active: () => false, end: async () => {}, cancel: async () => {} },
    localUndo: { open: () => false, apply: async () => {}, cancel: async () => {} },
    fullscreen: { shown: true, isActive: () => false, props: { disabled: false, onClick: async () => {} } },
    recentColors: { colors: recent, remember },
    windows: { isOpen: () => false, toggle: () => {}, open: () => {}, close: () => {} },
    pressureCalibration: {
      curve: penCurve,
      calibration: () => penCurve(),
      save: setPenCurve,
      reset: () => setPenCurve(samplePenCurve)
    },
    quickShape: { settings: () => ({ enabled: true }), update: () => {}, cancel: () => {} },
    developer: {
      debug: () => false,
      setDebug: () => {},
      liveTail: () => true,
      setLiveTail: () => {},
      adaptiveQuality: () => true,
      setAdaptiveQuality: () => {},
      showPenCursor: () => false,
      setShowPenCursor: () => {},
      predictStrokes: () => false,
      setPredictStrokes: () => {},
      inkTrail: () => false,
      setInkTrail: () => {},
      warmGpu: () => true,
      setWarmGpu: () => {},
      performanceMonitor: () => false,
      setPerformanceMonitor: () => {},
      faceMode: () => 'dom' as const,
      setFaceMode: () => {}
    },
    library: catalogueLibrary,
    chooseTool: tools.chooseTool,
    chooseLocalUndo: () => {},
    toggleTransform: () => {},
    choosePreset: async (id: string, slot: 'brush' | 'eraser' = 'brush') => {
      await tools.selectPreset(id, slot);
    },
    usePreset: () => {},
    loadColor: setColor,
    setColor,
    toggleTool: () => true,
    undo: () => {},
    redo: () => {},
    canUpdateSymmetry: () => true,
    selectionTool: () => undefined
  } as unknown as PaintOperatorSession;

  const operators = createOperatorDispatcher(fakeSession, createOperatorRegistry(createPaintOperators()), {
    onError: (cause) => setError(engineError('failed', errorMessage(cause), cause))
  });
  operators.register(
    createLegoOperators({
      openBrushStudio: () => {},
      openPen: () => {},
      openOptions: () => {},
      editLayout: () => {},
      setCell: () => {}
    })
  );

  const propertyRegistry = createPaintProperties(fakeSession, { state });
  const properties = legoPropertyServices(propertyRegistry);
  const services: LegoServices = {
    operators,
    properties: propertyRegistry,
    brushEditor: brushSettings,
    brush: properties.brush,
    color: {
      value: color,
      background: createMemo(() => tools.brush().backgroundColor ?? '#ffffff'),
      hsv: createMemo(() => hexToHsv(color())),
      recent: { colors: recent, remember },
      coolorus: {
        settings: coolorus,
        update: (patch) => {
          setCoolorus((current) => ({ ...current, ...patch }));
        }
      },
      oklch: {
        wheel: createMemo(() => hexToWheel(color())),
        edit: (wheel) => {
          void operators.dispatch('color.set', { color: wheelToHex(wheel) }, { source: 'part' });
        },
        settings,
        update: (patch) => {
          setSettings((current) => ({ ...current, ...patch }));
        }
      }
    },
    tools: {
      current: createMemo(tools.tool),
      preset: createMemo(tools.preset),
      eraserMode: tools.eraserMode,
      canClear: tools.canClear,
      erasesWithBrush: tools.erasesWithBrush
    },
    history: { canUndo: () => true, canRedo: () => false },
    files: { ready },
    windows: { isOpen: () => false },
    pen: {
      curve: penCurve,
      calibrated: () => true,
      marker: () => undefined,
      measured: () => []
    },
    symmetry: properties.symmetry,
    quickShape: { enabled: createMemo(() => true) },
    presets: {
      all: () => presets,
      listed: () => presets,
      resources: library.resources,
      drawn: tools.asDrawn,
      modified: tools.modified,
      recent: () => presets.slice(0, 7).map((preset) => preset.id),
      own: { deleting: () => new Map(), rename: () => false, remove: () => false, undo: () => {} }
    },
    view: {
      ...properties.view,
      fullscreen: { active: () => false }
    },
    transform: { active: () => false },
    layers: {
      properties: propertyRegistry,
      wantThumbnails: () => () => {},
      thumbnail: () => undefined,
      state,
      ready,
      maskView: createMemo(() => ({ overlay: false, paint: 'reveal' as const }))
    },
    options: { cell: deviceCell, workspaces: undefined }
  };

  return { services, tools, brushSettings, presets, error, library: catalogueLibrary };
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
