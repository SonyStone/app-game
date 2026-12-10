import type { PaintCommand } from '@app-game/paint-core/protocol';
import { documentOperations } from '@app-game/paint-core/operations/document';
import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import { defaultBrush } from '@app-game/paint-core/brush';
import { createDocument, type LayerAction } from '@app-game/paint-core/document';
import { identityPressureCurve, isIdentityPressureCurve, type PressureCurve } from '@app-game/paint-core/pressureCurve';
import { defaultPaintSymmetry, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { ok } from 'neverthrow';
import { createMemo, createSignal, untrack, type Accessor, type Setter } from 'solid-js';
import { vi } from 'vitest';
import { z } from 'zod';
import { createBrushFieldWrites, createBrushSettingsEditor, type createBrushTools } from '../../features/brush';
import { createBrushLibrary } from '../../features/brush-library';
import { createRecentColors } from '../../features/color';
import { createColorWheelSettings } from '../../features/color-wheel';
import { createCoolorusSettings } from '../../features/coolorus-wheel';
import { createDeveloperSettings } from '../../features/developer';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  defineOperator,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import { createEditGate, createModalFinishes } from '../../features/session';
import { engineError } from '../../shared/errors';
import type { FileCommandSet } from './FileMenu';
import { defaultCell } from './grid';
import { createLegoServices } from './LegoServices';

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

/**
 * LEGO services for frame and definition tests, made by the real `createLegoServices` over a session-shaped fake: a
 * brush signal instead of brush tools, spies for the session commands, and the real operator dispatcher, operator
 * set, property registry and brush settings editor bound to them. Preset I/O operators are spies, as the fake has no
 * preset library. Observe dispatches with `services.operators.observe`.
 *
 * A few services stay spies where tests assert calls and a fake library cannot run the real thing: the own-brush
 * commands and the layer images.
 */
export function createTestServices() {
  const [brush, setBrush] = createSignal({ ...defaultBrush(), color: '#ff0000' });
  const recentColors = createRecentColors();
  const errors = vi.fn();
  const [penCurve, setPenCurve] = createSignal<PressureCurve>();
  const [gridCell, setGridCell] = createSignal(defaultCell);
  const [view, setView] = createSignal({ zoom: 1, angle: 0, mirrored: false });
  const [symmetryMode, setSymmetryModeSignal] = createSignal<PaintSymmetry['mode']>('off');
  const [canUndo, setCanUndo] = createSignal(true);
  const [canRedo, setCanRedo] = createSignal(true);
  const [layerState, setLayerState] = createSignal(createDocument().state());
  const engineState = createMemo(() => ({ ...layerState(), canUndo: canUndo(), canRedo: canRedo() }));
  const ready = createMemo(() => true);
  const off = createMemo(() => false);
  const quickShape = createMemo(() => ({ enabled: true, delay: 500 }));
  // The calibration the pen curve stands for; only its curve is read.
  const calibration = createMemo(() => {
    const curve = penCurve();
    return curve && { curve, date: '', userAgent: '' };
  });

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

  const edit = (command: PaintCommand) => {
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

  const library = createBrushLibrary({});
  const brushSettings = createBrushEditor(brush, setBrush);
  const gate = createEditGate({
    engine: {
      send: edit,
      runEdit: async () => ok(undefined),
      async operate({ operation }) {
        if (operation.id === documentOperations.undo.id) {
          spies.undo();
          return canUndo() ? { status: 'committed' } : { status: 'noop', reason: 'Nothing to undo.' };
        }

        if (operation.id === documentOperations.redo.id) {
          spies.redo();
          return { status: 'committed' };
        }

        if (operation.id === documentOperations.import.id) {
          if ('file' in operation.params) {
            spies.fileImport(operation.params.file);
          }

          return { status: 'committed' };
        }

        switch (operation.id) {
          case documentOperations.maskOverlay.id: edit({ type: 'mask-overlay', ...operation.params }); break;
          case documentOperations.maskPaint.id: edit({ type: 'mask-paint', ...operation.params }); break;
          case documentOperations.blending.id: edit({ type: 'blending', ...operation.params }); break;
          case documentOperations.download.id: edit({ type: 'download' }); break;
          case documentOperations.png.id: edit({ type: 'png', ...operation.params }); break;
          case documentOperations.psd.id: edit({ type: 'psd', ...operation.params }); break;
        }

        if (operation.id !== documentOperations.layer.id && operation.id !== documentOperations.opacity.id) {
          return { status: 'committed' };
        }

        const action: LayerAction = operation.id === documentOperations.layer.id
          ? operation.params
          : { type: 'update', id: operation.params.id, patch: { opacity: operation.params.opacity } };
        if ('id' in action && !engineState().nodes.some(({ id }) => id === action.id)) {
          return { status: 'refused', code: 'missing-target', reason: `Layer ${action.id} does not exist.` };
        }

        spies.layerAction(action);
        return { status: 'committed' };
      }
    },
    selection: { cancel: vi.fn(), action: vi.fn() },
    transform: { cancel: vi.fn() },
    localUndo: { cancel: vi.fn() },
    active: () => new Set(),
    recorder: { command: vi.fn() },
    finishes: createModalFinishes()
  });

  const context = {
    brushSettings,
    ready,
    tool: () => 'brush' as const,
    tools: {
      brush,
      updateBrush: (patch: Partial<Brush>) => {
        if ('color' in patch && patch.color !== undefined && Object.keys(patch).length === 1) {
          spies.restoreColor(patch.color);
          return;
        }

        spies.updateBrush(patch);
      },
      scaleSize: vi.fn(),
      resetPreset: vi.fn(),
      savePreset: vi.fn(),
      savePresetAs: vi.fn(),
      deletePreset: vi.fn(),
      abandonPreset: vi.fn(),
      setSharedSize: vi.fn(),
      swapColors: () => spies.swapColors(),
      resetColors: () => spies.resetColors(),
      canClear: () => true,
      setEraserMode: (mode: 'clear' | 'preset') => spies.setEraserMode(mode)
    },
    engine: { state: engineState, canEdit: ready },
    selection: {
      isBusy: () => false,
      drawing: off,
      selectAll: vi.fn(),
      clear: vi.fn(),
      invert: vi.fn(),
      finish: vi.fn(),
      feather: vi.fn(),
      cancel: vi.fn(),
      setTool: vi.fn(),
      setMode: vi.fn(),
      updateWand: vi.fn()
    },
    camera: {
      camera: () => ({ x: 0, y: 0, ...view() }),
      zoomBy: vi.fn(),
      resetZoom: () => spies.resetZoom(),
      resetRotation: () => spies.resetRotation(),
      toggleMirror: () => setView((current) => ({ ...current, mirrored: !current.mirrored })),
      reset: vi.fn(),
      navigate: vi.fn(),
      present: vi.fn(),
      navigation: { close: vi.fn() }
    },
    symmetry: {
      symmetry: () => ({ ...defaultPaintSymmetry(), mode: symmetryMode() }),
      setMode: (mode: PaintSymmetry['mode'], _center, send) => {
        spies.symmetrySetMode(mode);
        send?.({ type: 'feature', feature: 'symmetry', command: { ...defaultPaintSymmetry(), mode } });
        return true;
      },
      toggle: (_center, send) => {
        spies.symmetryToggle();
        send?.({ type: 'feature', feature: 'symmetry', command: defaultPaintSymmetry() });
        return true;
      },
      update: vi.fn()
    },
    frames: { canUpdate: ready, add: vi.fn(), activate: vi.fn(), rename: vi.fn(), resize: vi.fn(), remove: vi.fn(), goTo: vi.fn() },
    drawingFolder: { supported: false, save: vi.fn(), open: vi.fn(), unlink: vi.fn(), allow: vi.fn() },
    canUpdateSymmetry: () => true,
    mixer: { cancelPick: vi.fn(), command: vi.fn(), pick: vi.fn(), available: off },
    colorPicker: { cancel: vi.fn(), arm: vi.fn(), settings: { update: vi.fn() } },
    fill: { update: vi.fn() },
    gradient: { fillSelection: vi.fn(), update: vi.fn() },
    placeImage: async (file: File) => {
      spies.filePlace(file);
      return { status: 'committed' };
    },
    transform: {
      setBox: vi.fn(), setSettings: vi.fn(), flip: vi.fn(), rotate: vi.fn(),
      distort: vi.fn(), warp: vi.fn(), warpGrid: vi.fn(),
      active: off, end: vi.fn(async () => undefined), cancelAndWait: vi.fn(async () => undefined), reset: vi.fn() },
    localUndo: {
      open: () => false, apply: vi.fn(async () => undefined), cancelAndWait: vi.fn(async () => undefined),
      update: vi.fn(), setDepth: vi.fn()
    },
    fullscreen: {
      shown: true,
      isActive: () => false,
      props: { disabled: false, onClick: () => void spies.fullscreenToggle() }
    },
    recentColors,
    windows: { toggle: (id: string) => spies.windowToggle(id), open: vi.fn(), close: vi.fn() },
    pressureCalibration: {
      calibration,
      save: (curve: PressureCurve) => spies.saveCurve(curve),
      reset: () => spies.resetCurve()
    },
    quickShape: {
      settings: quickShape,
      update: () => spies.quickShapeToggle(),
      cancel: vi.fn()
    },
    developer: createDeveloperSettings(),
    viewOptions: { update: vi.fn() },
    library,
    chooseTool: vi.fn(),
    chooseLocalUndo: vi.fn(),
    toggleTransform: async () => {
      spies.toggleTransform();
      return ok(undefined);
    },
    choosePreset: async (id: string) => {
      await spies.choosePreset(id);
      return ok(undefined);
    },
    usePreset: async (id: string) => {
      spies.usePreset(id);
      return ok(undefined);
    },
    loadColor: (color: string) => spies.setColor(color),
    setColor: (color: string) => spies.setColor(color),
    toggleTool: () => spies.toggleTool(),
    operate: gate.operate,
    selectionAction: gate.selectionAction,
    selectionTool: () => undefined
  } satisfies PaintOperatorSession;

  // Preset I/O becomes spies, as the fake session has no preset library to read or write.
  const overridden = new Set(['brush.importFile', 'brush.exportFile', 'brush.choosePreset']);
  const operators = createOperatorDispatcher(
    context,
    createOperatorRegistry<PaintOperatorSession>([
      ...createPaintOperators().filter((op) => !overridden.has(op.id)),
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
    ]),
    { onError: (cause) => errors(engineError('failed', errorMessage(cause), cause)) }
  );

  const services = createLegoServices(
    {
      operators,
      properties: createPaintProperties(context, { state: layerState }),
      recentColors,
      coolorus: createCoolorusSettings(),
      colorWheel: createColorWheelSettings(),
      tool: context.tool,
      ready,
      usePreset: context.usePreset,
      tools: {
        preset: () => '',
        eraserMode: () => 'clear',
        canClear: () => true,
        erasesWithBrush: () => false,
        editedResources: () => undefined,
        asDrawn: (preset) => preset,
        modified: () => false
      },
      library: { ...library, presets: () => [], resources: async () => ok([]) },
      engine: { state: engineState, maskView: createMemo(() => ({ overlay: false, paint: 'reveal' as const })) },
      windows: { isOpen: () => false },
      pressureCalibration: { curve: () => penCurve() ?? identityPressureCurve, calibration },
      penPressure: { marker: () => undefined, measured: () => [] },
      quickShape: context.quickShape,
      recentPresets: { recent: () => [] },
      transform: context.transform
    },
    () => spies.openBrushStudio(),
    (measure) => spies.openPen(measure),
    undefined,
    {
      cell: gridCell,
      setCell: (cell) => spies.setCell(cell),
      open: () => spies.openOptions(),
      editLayout: () => spies.editLayout()
    }
  );
  services.presets.recent = () => [];
  services.presets.own = { deleting: () => new Map(), rename: vi.fn(() => true), remove: vi.fn(() => true), undo: vi.fn() };
  services.layers.wantThumbnails = vi.fn(services.layers.wantThumbnails);
  services.layers.thumbnail = vi.fn(services.layers.thumbnail);

  return {
    services,
    spies,
    setBrush,
    brush,
    brushSettings,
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
  const [edit, setEdit] = createSignal<ReturnType<ReturnType<typeof createBrushTools>['documentEdit']>>(undefined, {
    ownedWrite: true
  });
  const selection = { preset: '', generation: 0 };
  const tools = {
    preset: () => '',
    selection: () => selection,
    currentSelection: () => selection,
    currentBrush: () => untrack(brush),
    writes: createBrushFieldWrites(),
    documentText: () => edit()?.abrDocument,
    documentEdit: () => edit(),
    setDocumentEdit: (_id: string, abrDocument: string, engine: Brush['engine'], resources: readonly BrushResource[]) =>
      setEdit({ base: undefined, abrDocument, engine, resources }),
    restoreDocumentEdit: (_id: string, restored: ReturnType<ReturnType<typeof createBrushTools>['documentEdit']>) =>
      setEdit(restored),
    updateBrush: (patch: Partial<Brush>) => setBrush((current) => ({ ...current, ...patch }))
  };
  return createBrushSettingsEditor({
    tools,
    brush,
    library: { find: () => undefined },
    engine: { putResources: async () => ok(undefined) }
  } as unknown as Parameters<typeof createBrushSettingsEditor>[0]);
}
