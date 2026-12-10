import type { createBrushSettingsEditor, createBrushTools } from '../brush';
import type { BrushLibrary } from '../brush-library';
import type { createPaintCamera } from '../camera';
import type { PaintEngine } from '../engine';
import type { OperatorDispatcher, PaintOperatorSession } from '../operators';
import type { createDocumentFeatures } from './createDocumentFeatures';
import type { SessionOverlays } from './createSessionOverlays';
import type { SessionTools } from './createSessionTools';

type Dispatcher = OperatorDispatcher<PaintOperatorSession>;

/**
 * Tool selection and color commands dispatch session operators. Hosts can also mutate the preset library
 * directly or edit the brush settings document, which updates tool state and uploads brush resources.
 * Those direct writes bypass operator admission and receipts.
 */
export function toolControls(
  library: BrushLibrary, tools: ReturnType<typeof createBrushTools>, brushSettings: ReturnType<typeof createBrushSettingsEditor>,
  toolset: SessionTools, operators: Dispatcher
) {
  const {
    uploads, mixer, presets, brushAdjust, colorPicker, fill, gradient, quickShape, recentPresets,
    canChangeBrush, selectionTool, paintsWithBrush, supportsSymmetry, masksWithBrush
  } = toolset;

  return {
    library,
    brushTools: sessionView(tools,
      'brush', 'tool', 'slot', 'preset', 'selection', 'changes', 'rememberedChanges', 'asDrawn', 'modified',
      'editedResources', 'sharedSize', 'eraserMode', 'erasesWithBrush', 'canClear'
    ),
    /**
     * The session's one editor of the current brush's document, which the brush studio and the
     * `brush.setting[<id>]` properties share; see `createBrushSettingsEditor`.
     */
    settings: brushSettings,
    current: tools.brush,
    tool: tools.tool,
    /** Settles when local brush preferences and the library are loaded. */
    loaded: tools.loaded,
    uploads: sessionView(uploads, 'busy'),
    presets: sessionView(presets, 'useBrush'),
    recentPresets,
    brushAdjust: sessionView(brushAdjust, 'anchor'),
    mixer: sessionView(mixer, 'picking', 'available'),
    colorPicker: {
      ...sessionView(colorPicker, 'armed', 'preview', 'canvasAction'),
      settings: sessionView(colorPicker.settings, 'source', 'size')
    },
    fill: sessionView(fill, 'settings'),
    gradient: sessionView(gradient, 'settings', 'preview'),
    quickShape: sessionView(quickShape, 'settings', 'hint'),
    /** Captures a reversible tool preview for the command palette. */
    rememberTools: toolset.rememberTools,
    canChangeBrush,
    paintsWithBrush,
    supportsSymmetry,
    masksWithBrush,
    selectionTool,
    chooseTool: (tool: Parameters<typeof toolset.chooseTool>[0]) =>
      operators.dispatch('tool.choose', { tool }, { source: 'session' }),
    choosePreset: async (id: string, slot?: 'brush' | 'eraser') => {
      await operators.dispatch('brush.selectPreset', { id, slot }, { source: 'session' });
    },
    usePreset: (id: string) => { void operators.dispatch('brush.usePreset', { id }, { source: 'session' }); },
    toggleTool: (tool: Parameters<typeof toolset.toggleTool>[0]) =>
      operators.dispatch('tool.toggle', { tool }, { source: 'session' }),
    setColor: (color: string) => operators.dispatch('color.set', { color }, { source: 'session' }),
    loadColor: (color: string) => operators.dispatch('color.load', { color }, { source: 'session' })
  };
}

/** Limits document and engine access to host observations and storage recovery. */
export function documentControls(engine: PaintEngine, features: ReturnType<typeof createDocumentFeatures>) {
  const { symmetry, canUpdateSymmetry, viewOptions, drawingFolder, frames, layerFilter, live } = features;
  return {
    engine: sessionView(engine,
      'session', 'mode', 'switching', 'state', 'saveState', 'metrics', 'paging', 'subscribeTelemetry',
      'maskView', 'debugTiles', 'storageLock', 'missingTiles', 'commandBusy'
    ),
    /** Mounts one canvas for the engine instance selected by the stage. */
    connectCanvas: engine.connect,
    /** Requests access after another tab's storage lock blocked opening this drawing. */
    takeOverDrawing: engine.takeOver,
    /** Restarts the engine directly to retry opening the drawing after a storage lock. */
    retryDrawing: () => engine.restart(),
    ready: engine.ready,
    symmetry: sessionView(symmetry, 'symmetry'),
    canUpdateSymmetry,
    viewOptions: sessionView(viewOptions, 'settings'),
    drawingFolder: sessionView(drawingFolder, 'status', 'supported'),
    frames: sessionView(frames, 'frames', 'activeFrame', 'linkTo'),
    layerFilter,
    live
  };
}

/** Keeps preview mutation inside the dispatcher and routes host navigation through the same gate. */
export function canvasControls(
  camera: ReturnType<typeof createPaintCamera>, { selection, transform, localUndo }: SessionOverlays, operators: Dispatcher
) {
  return {
    camera: {
      ...sessionView(camera, 'camera', 'current', 'navigation'),
      /** Applies navigation from a host gesture or control. */
      navigate: (next: Parameters<typeof camera.navigate>[0]) =>
        operators.dispatch('camera.navigate', next, { source: 'session' })
    },
    selection: sessionView(selection, 'summary', 'selected', 'busy', 'isBusy', 'drawing', 'hasClipboard', 'tool', 'mode', 'wand'),
    transform: sessionView(transform, 'active', 'bounds', 'box', 'settings'),
    /** The local undo tool's settings and session; see `createLocalUndo`. */
    localUndo: sessionView(localUndo, 'settings', 'gesture', 'shown', 'open', 'depth'),
    chooseLocalUndo: () => operators.dispatch('localUndo.choose', undefined, { source: 'session' }),
    toggleTransform: () => operators.dispatch('transform.toggle', undefined, { source: 'session' })
  };
}

/** Copies an explicit host API so omitted controller methods are absent at runtime too. */
function sessionView<Owner, Key extends Extract<keyof Owner, string>>(
  owner: Owner, ...keys: readonly Key[]
): Readonly<Pick<Owner, Key>> {
  return Object.fromEntries(keys.map((key) => [key, owner[key]])) as Pick<Owner, Key>;
}
