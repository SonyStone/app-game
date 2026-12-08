import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import { defaultBrush } from '@app-game/paint-core/brush';
import { createDocument, type LayerAction } from '@app-game/paint-core/document';
import { identityPressureCurve, isIdentityPressureCurve, type PressureCurve } from '@app-game/paint-core/pressureCurve';
import { defaultPaintSymmetry, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { ok } from 'neverthrow';
import { createMemo, createSignal, type Accessor, type Setter } from 'solid-js';
import { vi } from 'vitest';
import { createBrushSettingsEditor } from '../../features/brush/createBrushSettingsEditor';
import { createColorWheelSettings, hexToWheel, wheelToHex } from '../../features/color-wheel';
import { createRecentColors } from '../../features/color/createRecentColors';
import { hexToHsv } from '../../features/color/hsv';
import { createCoolorusSettings } from '../../features/coolorus-wheel/createCoolorusSettings';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  defineOperator,
  type PaintOperatorSession
} from '../../features/operators';
import type { PaintSession } from '../../features/session';
import { engineError } from '../../shared/errors';
import { z } from 'zod';
import type { FileCommandSet } from './FileMenu';
import { defaultCell } from './grid';
import { createLegoOperators } from './legoOperators';
import type { LegoServices } from './LegoServices';

/** Spy file commands for mounting `PartsTray` or `BoardView` without a session; `ready` follows `ready`. */
export function createTestFileCommands(ready: () => boolean = () => true) {
  return {
    get ready() {
      return ready();
    },
    import: vi.fn(),
    download: vi.fn(),
    png: vi.fn(),
    psd: vi.fn(),
    place: vi.fn()
  } satisfies FileCommandSet;
}

/** Fake narrow capabilities for frame/definition tests, backed by a real operator dispatcher. */
export function createTestServices() {
  const [brush, setBrush] = createSignal({ ...defaultBrush(), color: '#ff0000' });
  const value = createMemo(() => brush().color);
  const recent = createRecentColors();
  const errors = vi.fn();
  const [penCurve, setPenCurve] = createSignal<PressureCurve>();
  const [gridCell, setGridCell] = createSignal(defaultCell);
  const [view, setView] = createSignal({ zoom: 1, angle: 0 });
  const [symmetryMode, setSymmetryModeSignal] = createSignal<PaintSymmetry['mode']>('off');
  const [canUndo, setCanUndo] = createSignal(true);
  const [canRedo, setCanRedo] = createSignal(true);
  const [layerState, setLayerState] = createSignal(createDocument().state());
  const ready = createMemo(() => true);

  const spies = {
    setColor: vi.fn((color: string) => setBrush((current) => ({ ...current, color }))),
    restoreColor: vi.fn((color: string) => setBrush((current) => ({ ...current, color }))),
    swapColors: vi.fn(),
    resetColors: vi.fn(),
    updateBrush: vi.fn((patch: Partial<Brush>) => setBrush((current) => ({ ...current, ...patch }))),
    toggleTool: vi.fn(() => true),
    setEraserMode: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    symmetryToggle: vi.fn(),
    symmetrySetMode: vi.fn((mode: PaintSymmetry['mode']) => setSymmetryModeSignal(mode)),
    quickShapeToggle: vi.fn(),
    windowToggle: vi.fn(),
    openBrushStudio: vi.fn(),
    openPen: vi.fn(),
    openOptions: vi.fn(),
    editLayout: vi.fn(),
    setCell: vi.fn((cell: number) => setGridCell(cell)),
    saveCurve: vi.fn((curve: PressureCurve) => setPenCurve(isIdentityPressureCurve(curve) ? undefined : curve)),
    resetCurve: vi.fn(() => setPenCurve(undefined)),
    importBrushFile: vi.fn(async (_file: File) => {}),
    exportBrushFile: vi.fn(async (_id: string) => {}),
    usePreset: vi.fn(),
    choosePreset: vi.fn(async (_id: string) => {}),
    toggleTransform: vi.fn(),
    layerAction: vi.fn((_action: LayerAction) => {}),
    blending: vi.fn((_linear: boolean) => {}),
    maskOverlay: vi.fn((_enabled: boolean) => {}),
    maskPaint: vi.fn((_paint: 'reveal' | 'hide') => {}),
    fileImport: vi.fn((_file: Blob) => {}),
    fileDownload: vi.fn(),
    filePng: vi.fn(),
    filePsd: vi.fn(),
    filePlace: vi.fn((_file: File) => {}),
    resetZoom: vi.fn(() => setView((current) => ({ ...current, zoom: 1 }))),
    resetRotation: vi.fn(() => setView((current) => ({ ...current, angle: 0 }))),
    fullscreenToggle: vi.fn(async () => {})
  };

  const edit: PaintOperatorSession['edit'] = (command) => {
    switch (command.type) {
      case 'layer':
        spies.layerAction(command.action);
        break;
      case 'blending':
        spies.blending(command.linear);
        break;
      case 'mask-overlay':
        spies.maskOverlay(command.enabled);
        break;
      case 'mask-paint':
        spies.maskPaint(command.paint);
        break;
      case 'import':
        if ('file' in command) {
          spies.fileImport(command.file);
        }
        break;
      case 'download':
        spies.fileDownload();
        break;
      case 'png':
        spies.filePng();
        break;
      case 'psd':
        spies.filePsd();
        break;
    }
  };

  const fakeSession = {
    ready,
    tool: () => 'brush' as const,
    tools: {
      updateBrush: (patch: Partial<Brush>) => {
        if ('color' in patch && patch.color !== undefined && Object.keys(patch).length === 1) {
          spies.restoreColor(patch.color);
          return;
        }

        spies.updateBrush(patch);
      },
      scaleSize: vi.fn(),
      swapColors: () => spies.swapColors(),
      resetColors: () => spies.resetColors(),
      canClear: () => true,
      setEraserMode: (mode: 'clear' | 'preset') => spies.setEraserMode(mode)
    },
    engine: {
      state: () => ({ ...layerState(), canUndo: canUndo(), canRedo: canRedo() }),
      canEdit: ready
    },
    selection: {
      isBusy: () => false,
      drawing: () => false,
      action: vi.fn(),
      selectAll: vi.fn(),
      clear: vi.fn(),
      invert: vi.fn(),
      finish: vi.fn(),
      cancel: vi.fn(),
      setTool: vi.fn()
    },
    edit,
    camera: {
      camera: () => ({ x: 0, y: 0, zoom: view().zoom, angle: view().angle, mirrored: false }),
      zoomBy: vi.fn(),
      resetZoom: () => spies.resetZoom(),
      resetRotation: () => spies.resetRotation(),
      toggleMirror: vi.fn(),
      reset: vi.fn(),
      navigation: { close: vi.fn() }
    },
    symmetry: {
      symmetry: () => ({ ...defaultPaintSymmetry(), mode: symmetryMode() }),
      update: (next: PaintSymmetry) => {
        spies.symmetrySetMode(next.mode);
        return true;
      }
    },
    mixer: { cancelPick: vi.fn() },
    colorPicker: { cancel: vi.fn() },
    images: { place: (file: File) => spies.filePlace(file) },
    transform: { active: () => false, end: vi.fn(async () => {}), cancel: vi.fn(async () => {}) },
    localUndo: { open: () => false, apply: vi.fn(async () => {}), cancel: vi.fn(async () => {}) },
    fullscreen: { shown: true, isActive: () => false, props: { disabled: false, onClick: () => spies.fullscreenToggle() } },
    recentColors: recent,
    windows: { isOpen: () => false, toggle: (id: string) => spies.windowToggle(id), open: vi.fn(), close: vi.fn() },
    pressureCalibration: {
      curve: () => penCurve() ?? identityPressureCurve,
      calibration: () => penCurve(),
      save: (curve: PressureCurve) => spies.saveCurve(curve),
      reset: () => spies.resetCurve()
    },
    quickShape: { settings: () => ({ enabled: true }), update: () => spies.quickShapeToggle(), cancel: vi.fn() },
    developer: {
      debug: () => false,
      setDebug: vi.fn(),
      liveTail: () => true,
      setLiveTail: vi.fn(),
      adaptiveQuality: () => true,
      setAdaptiveQuality: vi.fn(),
      showPenCursor: () => false,
      setShowPenCursor: vi.fn(),
      predictStrokes: () => false,
      setPredictStrokes: vi.fn(),
      inkTrail: () => false,
      setInkTrail: vi.fn(),
      warmGpu: () => true,
      setWarmGpu: vi.fn(),
      performanceMonitor: () => false,
      setPerformanceMonitor: vi.fn(),
      faceMode: () => 'dom' as const,
      setFaceMode: vi.fn()
    },
    library: { find: () => undefined, resources: vi.fn(async () => ok([])), assets: vi.fn(async () => ok([])) },
    chooseTool: vi.fn(),
    chooseLocalUndo: vi.fn(),
    toggleTransform: () => spies.toggleTransform(),
    choosePreset: (id: string) => spies.choosePreset(id),
    usePreset: (id: string) => spies.usePreset(id),
    loadColor: (color: string) => spies.setColor(color),
    setColor: (color: string) => spies.setColor(color),
    toggleTool: () => spies.toggleTool(),
    undo: () => spies.undo(),
    redo: () => spies.redo(),
    canUpdateSymmetry: () => true,
    selectionTool: () => undefined
  } as unknown as PaintOperatorSession;

  // Replace the few operators whose test assertions spy directly on mock behavior (symmetry toggle, brush zip import/export, choosePreset).
  const overridden = new Set(['symmetry.toggle', 'brush.importFile', 'brush.exportFile', 'brush.choosePreset']);
  const baseOperators = createPaintOperators().filter((op) => !overridden.has(op.id));
  const registry = createOperatorRegistry<PaintOperatorSession>([
    ...baseOperators,
    defineOperator<PaintOperatorSession>({
      id: 'symmetry.toggle',
      label: 'Toggle symmetry',
      category: 'symmetry',
      when: (s) => s.canUpdateSymmetry(),
      run: () => spies.symmetryToggle()
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>>({
      id: 'brush.choosePreset',
      label: 'Choose brush preset',
      category: 'brush',
      params: z.object({ id: z.string().min(1) }),
      run: (_s, { id }) => spies.choosePreset(id)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ file: z.ZodCustom<File> }>>({
      id: 'brush.importFile',
      label: 'Import brush file',
      category: 'brush',
      params: z.object({ file: z.instanceof(File) }),
      run: (_s, { file }) => spies.importBrushFile(file)
    }),
    defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>>({
      id: 'brush.exportFile',
      label: 'Export brush file',
      category: 'brush',
      params: z.object({ id: z.string().min(1) }),
      run: (_s, { id }) => spies.exportBrushFile(id)
    })
  ]);
  const rawOperators = createOperatorDispatcher(fakeSession, registry, {
    onError: (cause) => errors(engineError('failed', errorMessage(cause), cause))
  });
  rawOperators.register(
    createLegoOperators({
      openBrushStudio: () => spies.openBrushStudio(),
      openPen: (measure) => spies.openPen(measure),
      openOptions: () => spies.openOptions(),
      editLayout: () => spies.editLayout(),
      setCell: (cell) => spies.setCell(cell)
    })
  );
  const operators = {
    ...rawOperators,
    dispatch: vi.fn(rawOperators.dispatch) as typeof rawOperators.dispatch,
    reportError: vi.fn(rawOperators.reportError) as typeof rawOperators.reportError
  };

  const services: LegoServices = {
    operators,
    brushEditor: createBrushEditor(brush, setBrush),
    brush: {
      size: createMemo(() => brush().size),
      opacity: createMemo(() => brush().opacity),
      maxSize: createMemo(() => 5000 as const)
    },
    color: {
      value,
      background: createMemo(() => brush().backgroundColor ?? '#ffffff'),
      hsv: createMemo(() => hexToHsv(value())),
      recent,
      coolorus: createCoolorusSettings(),
      oklch: {
        wheel: createMemo(() => hexToWheel(value())),
        edit: vi.fn((wheel) => {
          void operators.dispatch('color.set', { color: wheelToHex(wheel) }, { source: 'part' });
        }),
        ...createColorWheelSettings()
      }
    },
    tools: {
      current: createMemo(() => 'brush' as const),
      preset: createMemo(() => ''),
      eraserMode: () => 'clear' as const,
      canClear: () => true,
      erasesWithBrush: () => false
    },
    windows: { isOpen: () => false },
    pen: {
      curve: () => penCurve() ?? identityPressureCurve,
      calibrated: () => !!penCurve(),
      marker: () => undefined,
      measured: () => []
    },
    symmetry: { mode: createMemo(symmetryMode) },
    quickShape: { enabled: createMemo(() => true) },
    presets: {
      all: () => [],
      listed: () => [],
      resources: vi.fn(async () => ok([])),
      drawn: (preset) => preset,
      modified: () => false,
      recent: () => [],
      own: {
        deleting: () => new Map(),
        rename: vi.fn(() => true),
        remove: vi.fn(() => true),
        undo: vi.fn()
      }
    },
    transform: { active: () => false },
    layers: {
      wantThumbnails: vi.fn(() => vi.fn()),
      thumbnail: vi.fn(() => undefined),
      state: layerState,
      ready,
      maskView: createMemo(() => ({ overlay: false, paint: 'reveal' as const }))
    },
    view: {
      zoom: createMemo(() => view().zoom),
      angle: createMemo(() => view().angle),
      fullscreen: { active: () => false }
    },
    options: { cell: () => gridCell(), workspaces: undefined }
  };
  return {
    services,
    spies,
    setBrush,
    brush,
    errors,
    setView,
    setSymmetryMode: setSymmetryModeSignal,
    setLayerState,
    setCanUndo,
    setCanRedo
  };
}

/**
 * The real brush settings editor over `brush`, as a session without presets has it: the brush's own document, with
 * document edits held for the one unnamed preset and published into `brush`.
 */
function createBrushEditor(brush: Accessor<Brush>, setBrush: Setter<Brush>) {
  const [edit, setEdit] = createSignal<ReturnType<PaintSession['tools']['documentEdit']>>(undefined, {
    ownedWrite: true
  });
  const tools = {
    preset: () => '',
    documentText: () => edit()?.abrDocument,
    documentEdit: () => edit(),
    setDocumentEdit: (_id: string, abrDocument: string, engine: Brush['engine'], resources: readonly BrushResource[]) =>
      setEdit({ base: undefined, abrDocument, engine, resources }),
    restoreDocumentEdit: (_id: string, restored: ReturnType<PaintSession['tools']['documentEdit']>) =>
      setEdit(restored),
    updateBrush: (patch: Partial<Brush>) => setBrush((current) => ({ ...current, ...patch }))
  };
  return createBrushSettingsEditor({
    tools,
    brush,
    library: { find: () => undefined },
    engine: { putResources: async () => ok(undefined) }
  } as unknown as PaintSession);
}
