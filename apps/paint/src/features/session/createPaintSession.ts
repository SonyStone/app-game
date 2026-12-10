import { documentOperations } from '@app-game/paint-core/operations/document';
import { createImagePlacement } from '../layers';
import { boundsCorners } from './createDocumentFeatures';
import { assemblePaintFeatures, type PaintSessionOptions } from './sessionRecipe';

/**
 * One open drawing without any layout. Variants read engine and tool state, bind their canvas and controls, and
 * dispatch drawing commands through `operators`. Each variant arranges its UI around the same saved drawing.
 *
 * The session also takes over page behavior every variant needs: the context menu and browser page gestures are
 * blocked, the editor element gets the pointer type attribute, a paused renderer restores itself, palms beside the pen
 * are ignored, and once Chrome stops reporting pen hover the drawing moves to a new tab (see `SessionNotices`). In the
 * Android shell app the shell supplies pen hover instead, so no move is offered, and its back button closes the
 * variant's open panel (see `createNativeShell`). Must be created within a Solid owner; disposing the owner stops the
 * engine.
 */
export function createPaintSession(options: PaintSessionOptions = {}) {
  const {
    setEditor, stage, setStage, canvas, setCanvas, error, setError, cursor, setCursor,
    developer, library, tools, brushSettings, engine, selection, size, monitor, camera, toolset, documentFeatures,
    transform, localUndo, canStartEdit, guards, colorWheel, recentColors, coolorus, layerThumbnails, windows,
    pressureCalibration, penPressure, properties, operators, canvasInput, touchHistory, canTouchHistory,
    restoreRenderer, visibleArea, createShortcuts
  } = assemblePaintFeatures(options);
  const images = createImagePlacement({
    canPlace: canStartEdit,
    place: (file) => void operators.dispatch('file.placeImage', { file }, { source: 'session' })
  });
  const { symmetry, viewOptions, drawingFolder, frames, layerFilter, live, canUpdateSymmetry } = documentFeatures;
  const {
    uploads, mixer, presets, brushAdjust, colorPicker, fill, gradient, hiddenLayer, quickShape, recentPresets,
    canChangeBrush, selectionTool, paintsWithBrush, supportsSymmetry, masksWithBrush, blockCursor, cursorSize
  } = toolset;

  return {
    /** Binds the element that holds the whole variant: fullscreen and the pointer type attribute apply to it. */
    setEditor,
    /** Binds the drawing workspace, whose size is the view size; see `PaintStage`. */
    setStage,
    stage,
    /** Binds the drawing canvas; see `PaintStage`. */
    setCanvas,
    canvas,
    /** The latest failure to show, until dismissed or restored; see `SessionNotices`. */
    error,
    setError,
    /** The hovering or drawing pointer in canvas CSS pixels, while over the canvas; canvas input sets it. */
    cursor,
    developer,
    library,
    tools: sessionView(tools,
      'brush', 'tool', 'slot', 'preset', 'selection', 'changes', 'rememberedChanges', 'asDrawn', 'modified',
      'editedResources', 'sharedSize', 'eraserMode', 'erasesWithBrush', 'canClear'
    ),
    /**
     * The session's one editor of the current brush's document, which the brush studio and the
     * `brush.setting[<id>]` properties share; see `createBrushSettingsEditor`.
     */
    brushSettings,
    brush: tools.brush,
    tool: tools.tool,
    engine: sessionView(engine,
      'session', 'mode', 'switching', 'state', 'saveState', 'metrics', 'paging', 'subscribeTelemetry',
      'maskView', 'debugTiles', 'storageLock', 'missingTiles', 'commandBusy'
    ),
    /** Mounts one canvas for the engine instance selected by the stage. */
    connectCanvas: engine.connect,
    /** Requests access after another tab's storage lock blocked opening this drawing. */
    takeOverDrawing: engine.takeOver,
    /** Restarts the engine to retry opening the drawing after a storage lock. */
    retryDrawing: () => engine.restart(),
    ready: engine.ready,
    /** Settles when local brush preferences and the library are loaded. */
    brushesLoaded: tools.loaded,
    selection: sessionView(selection, 'summary', 'selected', 'busy', 'isBusy', 'drawing', 'hasClipboard', 'tool', 'mode', 'wand'),
    size,
    monitor,
    camera: {
      ...sessionView(camera, 'camera', 'current', 'navigation'),
      /** Applies navigation from a host gesture or control. */
      navigate: (next: Parameters<typeof camera.navigate>[0]) =>
        operators.dispatch('camera.navigate', next, { source: 'session' })
    },
    uploads: sessionView(uploads, 'busy'),
    mixer: sessionView(mixer, 'picking', 'available'),
    presets: sessionView(presets, 'useBrush'),
    brushAdjust: sessionView(brushAdjust, 'anchor'),
    colorPicker: {
      ...sessionView(colorPicker, 'armed', 'preview', 'canvasAction'),
      settings: sessionView(colorPicker.settings, 'source', 'size')
    },
    fill: sessionView(fill, 'settings'),
    gradient: sessionView(gradient, 'settings', 'preview'),
    hiddenLayer,
    quickShape: sessionView(quickShape, 'settings', 'hint'),
    recentPresets,
    /** Captures a reversible tool preview for the command palette. */
    rememberTools: toolset.rememberTools,
    canChangeBrush,
    selectionTool,
    paintsWithBrush,
    supportsSymmetry,
    masksWithBrush,
    blockCursor,
    cursorSize,
    chooseTool: (tool: Parameters<typeof toolset.chooseTool>[0]) =>
      operators.dispatch('tool.choose', { tool }, { source: 'session' }),
    chooseLocalUndo: () => operators.dispatch('localUndo.choose', undefined, { source: 'session' }),
    choosePreset: async (id: string, slot?: 'brush' | 'eraser') => {
      await operators.dispatch('brush.selectPreset', { id, slot }, { source: 'session' });
    },
    usePreset: (id: string) => { void operators.dispatch('brush.usePreset', { id }, { source: 'session' }); },
    toggleTransform: () => operators.dispatch('transform.toggle', undefined, { source: 'session' }),
    toggleTool: (tool: Parameters<typeof toolset.toggleTool>[0]) =>
      operators.dispatch('tool.toggle', { tool }, { source: 'session' }),
    setColor: (color: string) => operators.dispatch('color.set', { color }, { source: 'session' }),
    loadColor: (color: string) => operators.dispatch('color.load', { color }, { source: 'session' }),
    symmetry: sessionView(symmetry, 'symmetry'),
    viewOptions: sessionView(viewOptions, 'settings'),
    drawingFolder: sessionView(drawingFolder, 'status', 'supported'),
    frames: sessionView(frames, 'frames', 'activeFrame', 'linkTo'),
    layerFilter,
    live,
    canUpdateSymmetry,
    images,
    transform: sessionView(transform, 'active', 'bounds', 'box', 'settings'),
    /** The local undo tool's settings and session; see `createLocalUndo`. */
    localUndo: sessionView(localUndo, 'settings', 'gesture', 'shown', 'open', 'depth'),
    fullscreen: {
      shown: guards.fullscreen.shown,
      isActive: guards.fullscreen.isActive,
      props: {
        get 'aria-label'() { return guards.fullscreen.props['aria-label']; },
        get 'aria-pressed'() { return guards.fullscreen.props['aria-pressed']; },
        get title() { return guards.fullscreen.props.title; },
        get disabled() { return guards.fullscreen.props.disabled; },
        async onClick() {
          await operators.dispatch('view.toggleFullscreen', undefined, { source: 'session' });
        }
      }
    },
    colorWheel,
    /** Recent colors shared by every picker and mixing palette in this session. */
    recentColors,
    /** Persisted Coolorus preferences shared by all picker instances. */
    coolorus,
    /** Images of each layer's pixels for layer panels, made only while one wants them; see `createLayerThumbnails`. */
    layerThumbnails,
    recorder: guards.recorder,
    /** Palm rejection settings, remembered on this device; see `PalmRejectionControls`. */
    palmSettings: guards.palmSettings,
    /** Whether the browser reports the pen hovering; drives palm rejection without hover and `freshTab`. */
    penHover: guards.penHover,
    /** Touches on the pen hand's side of the pen being ignored; see `PalmRejectionDebug`. */
    palm: guards.palm,
    /** Moving the drawing to a new tab once Chrome loses the pen hover; see `SessionNotices`. */
    freshTab: guards.freshTab,
    /** Paint inside the Android shell app: forwarded pen hover, back handling and native calls. */
    nativeShell: guards.nativeShell,
    /**
     * The floating windows every variant can open: the mixing palette, the pen settings and the pen pressure
     * calibration; see `SessionWindows`.
     */
    windows,
    /**
     * This device's pen pressure curve, remembered on this device: `canvasInput` maps every pen sample through it
     * before every stroke processor.
     */
    pressureCalibration,
    /** The pen's raw pressure on the canvases where the curve is edited, such as the brush studio's drawing pad. */
    penPressure,
    /** Live scalar and keyed layer properties shared by the variant and debug tools. */
    properties,
    /** Self-describing operator registry and dispatcher shared by shortcuts, UI hosts, and debug tools. */
    operators,
    canvasInput,
    /** Whether a two- or three-finger tap can perform history or close a modal preview. */
    canTouchHistory,
    /** Dispatches touch Undo or Redo and calls the optional callback once a history change commits. */
    touchHistory,
    createShortcuts,
    setWorkerEnabled,
    restoreRenderer,
    undo,
    redo: () => operators.dispatch(documentOperations.redo.id, undefined, { source: 'session' }),
    visibleArea,
    boundsCorners
  };

  /** Dispatches Undo with the same modal policy as a shortcut or a part. */
  function undo() {
    return operators.dispatch(documentOperations.undo.id, undefined, { source: 'session' });
  }

  /**
   * Switches the execution mode after pending selection edits, uploads and brush commands. An engine that cannot
   * checkpoint is restarted in the other mode from the saved drawing.
   */
  function setWorkerEnabled(enabled: boolean) {
    if (selection.isBusy() || toolset.uploads.isBusy() || engine.isCommandBusy()) {
      return;
    }

    const next = enabled ? 'worker' : 'main';
    if (engine.switchMode(next) || engine.restart(next)) {
      toolset.mixer.cancelPick();
      toolset.colorPicker.cancel();
      setCursor(undefined);
      camera.navigation.close();
    }
  }
}

/** A drawing session; see `createPaintSession`. */
export type PaintSession = ReturnType<typeof createPaintSession>;

/** Copies an explicit host API so omitted controller methods are absent at runtime too. */
function sessionView<Owner, Key extends Extract<keyof Owner, string>>(
  owner: Owner, ...keys: readonly Key[]
): Readonly<Pick<Owner, Key>> {
  return Object.fromEntries(keys.map((key) => [key, owner[key]])) as Pick<Owner, Key>;
}
