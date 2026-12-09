import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import type { Point } from '@app-game/paint-core/camera';
import type { SelectionEvent } from '@app-game/paint-core/protocol';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { createSignal, onCleanup } from 'solid-js';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { clearAbrBrush } from '../abr';
import { clearRoundBrush, createBrushTools } from '../brush';
import { createBrushLibrary, createBrushStorage } from '../brush-library';
import { createPaintCamera, createViewSize } from '../camera';
import { createColorWheelSettings } from '../color-wheel';
import { createRecentColors } from '../color/createRecentColors';
import { createCoolorusSettings } from '../coolorus-wheel/createCoolorusSettings';
import { capturePaintErrors } from '../debug/capturePaintErrors';
import { paintFrameBreadcrumbsEnabled } from '../debug/paintBreadcrumbs';
import { installPaintDebug } from '../debug/paintDebug';
import { createPaintTrace } from '../debug/paintTrace';
import { createDeveloperSettings } from '../developer';
import { createPaintEngine, type FrameEvent } from '../engine';
import { arrivalStorageWaitMs } from '../fresh-tab';
import { createLayerThumbnails } from '../layer-thumbnails';
import { saveFile } from '../native-shell';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  type PaintOperatorSession
} from '../operators';
import { createPerformanceMonitor } from '../performance';
import { createPenPressureProbe, createPressureCalibration } from '../pressure-calibration';
import { radialLayout } from '../radial-menu';
import { createAutoRestore } from './createAutoRestore';
import { createCanvasInput } from './createCanvasInput';
import { createDeviceGuards } from './createDeviceGuards';
import { boundsCorners, createDocumentFeatures, visibleAreaOf } from './createDocumentFeatures';
import { createEditGate } from './createEditGate';
import { createPaintShortcuts } from './createPaintShortcuts';
import { createSessionOverlays } from './createSessionOverlays';
import { createSessionTools, type SessionTools } from './createSessionTools';
import { createSessionWindows } from './createSessionWindows';

/**
 * One open drawing without any layout: the engine, camera, brushes, tools, selection, layers, frames and the other
 * feature controllers, wired to each other, plus the commands that span several of them. Every Paint variant creates
 * one session and arranges its own UI around it, so variants differ only in presentation and all open the same
 * saved drawing.
 *
 * The session also takes over page behavior every variant needs: the context menu and browser page gestures are
 * blocked, the editor element gets the pointer type attribute, a paused renderer restores itself, palms beside the pen
 * are ignored, and once Chrome stops reporting pen hover the drawing moves to a new tab (see `SessionNotices`). In the
 * Android shell app the shell supplies pen hover instead, so no move is offered, and its back button closes the
 * variant's open panel (see `createNativeShell`). Must be created within a Solid owner; disposing the owner stops the
 * engine.
 */
export function createPaintSession(options: {
  /** The variant's open panel, recorded with input recordings; omitted when the variant has none. */
  panel?: () => string | undefined;
  /**
   * The saved drawing to open, `paint-studio` by default: the one every variant shares. A feature demo passes a
   * name of its own, so trying it never touches the user's drawing.
   */
  storageName?: string;
  /** The primary standalone editor may expose its dev/test bridge. */
  debugBridge?: boolean;
} = {}) {
  const [editor, setEditor] = createSignal<HTMLElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  const [error, setError] = createSignal<PaintError>();
  const [cursor, setCursor] = createSignal<Point>();

  const size = createViewSize(stage);
  const developer = createDeveloperSettings();
  const brushStorage = createBrushStorage({ onError: setError });
  const library = createBrushLibrary({ storage: brushStorage, onError: setError });
  const tools = createBrushTools({
    library,
    onError: (message) => setError(brushError('restore', message)),
    storage: brushStorage,
    clear: (brush) => (brush.engine?.id === 'abr' ? clearAbrBrush(brush) : clearRoundBrush(brush))
  });
  const layerThumbnails = createLayerThumbnails();
  const trace = paintDebugEnabled && options.debugBridge ? createPaintTrace(500, import.meta.env.DEV) : undefined;
  if (import.meta.env.DEV && trace) {
    onCleanup(capturePaintErrors(window, trace.recordPageError));
  }

  // Engine lifecycle hooks are bound explicitly once their target controllers exist below.
  let onSelectionEvent: ((event: SelectionEvent) => void) | undefined;
  let onPrepareEngine: (() => ReturnType<SessionTools['uploads']['restore']>) | undefined;
  let onFrameEvent: ((event: FrameEvent) => void) | undefined;

  const engine = createPaintEngine({
    settings: developer,
    onError: setError,
    onSelection: (event) => onSelectionEvent?.(event),
    prepare: () => onPrepareEngine?.(),
    frames: {
      enabled: () => developer.performanceMonitor() || (import.meta.env.DEV && !!trace && paintFrameBreadcrumbsEnabled()),
      receive: (event) => onFrameEvent?.(event)
    },
    observers: [layerThumbnails.observer],
    debug: trace?.observer,
    storageName: options.storageName,
    storageWaitMs: arrivalStorageWaitMs(),
    save: (blob, name) =>
      void saveFile(blob, name).catch((cause: unknown) =>
        setError(engineError('failed', `${name} could not be saved: ${errorMessage(cause)}`, cause))
      )
  });

  const monitor = createPerformanceMonitor({ enabled: developer.performanceMonitor, label: engine.mode, size });
  onFrameEvent = (event) => monitor.record(event);

  const camera = createPaintCamera({
    restored: () => engine.restored()?.camera,
    size,
    ready: engine.canEdit,
    send: engine.send,
    bounds: () => canvas()?.getBoundingClientRect(),
    puck: { size: radialLayout.puck, reach: radialLayout.reach }
  });

  const visibleArea = () => visibleAreaOf(camera.current(), size());

  const { selection, transform, localUndo, canStartEdit } = createSessionOverlays({
    engine,
    camera,
    size,
    cursor,
    tool: tools.tool,
    visibleArea,
    onError: setError
  });
  onSelectionEvent = (event) => selection.receive(event);

  const colorWheel = createColorWheelSettings();
  const recentColors = createRecentColors();
  const coolorus = createCoolorusSettings();
  const windows = createSessionWindows();
  const pressureCalibration = createPressureCalibration();
  const penPressure = createPenPressureProbe();

  const guards = createDeviceGuards({
    editor,
    canvas,
    engine,
    tools,
    camera,
    transform,
    localUndo,
    selection,
    developer,
    pressureCalibration,
    error,
    onError: setError,
    panel: () => options.panel?.()
  });

  const editGate = createEditGate({
    engine,
    selection,
    transform,
    localUndo,
    recorder: guards.recorder
  });

  /** Clears the failure and restarts the renderer, which repeats the ready handshake and the preset upload. */
  const restoreRenderer = () => {
    setError(undefined);
    editGate.edit({ type: 'recover' });
  };
  createAutoRestore({ error, restore: restoreRenderer });

  const toolset = createSessionTools({
    engine,
    camera,
    size,
    cursor,
    visibleArea,
    selection,
    transform,
    localUndo,
    windows,
    library,
    tools,
    edit: editGate.edit,
    onError: setError
  });
  onPrepareEngine = () => toolset.uploads.restore();

  const documentFeatures = createDocumentFeatures({
    engine,
    camera,
    size,
    cursor,
    selection,
    tools,
    canStartEdit,
    edit: editGate.edit,
    onError: setError
  });

  const canvasInput = createCanvasInput({
    camera,
    size,
    stage,
    tools,
    engine,
    selection,
    transform,
    localUndo,
    toolset,
    guards,
    developer,
    pressureCalibration,
    edit: editGate.edit,
    setCursor
  });

  const operatorContext: PaintOperatorSession = {
    ...editGate,
    ...toolset,
    ...documentFeatures,
    ready: engine.ready,
    tool: tools.tool,
    tools,
    engine,
    selection,
    camera,
    transform,
    localUndo,
    fullscreen: guards.fullscreen,
    recentColors,
    windows,
    pressureCalibration,
    developer,
    library
  };
  const operators = createOperatorDispatcher(operatorContext, createOperatorRegistry(createPaintOperators()), {
    onError: (cause) => setError(engineError('failed', errorMessage(cause), cause))
  });
  if (trace) {
    operators.observe(trace.recordOperator);
  }

  if (paintDebugEnabled && trace) {
    installPaintDebug(trace, {
      engine,
      canvas,
      error,
      size,
      tool: tools.tool,
      camera: camera.current,
      brush: () => {
        const id = tools.preset();
        const { size: brushSize, color } = tools.brush();
        return { id, name: library.find(id)?.name, size: brushSize, color };
      },
      operators
    });
  }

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
    /** The hovering or drawing pointer in canvas CSS pixels, while over the canvas. */
    cursor,
    setCursor,
    developer,
    library,
    tools,
    brush: tools.brush,
    tool: tools.tool,
    engine,
    ready: engine.ready,
    selection,
    edit: editGate.edit,
    size,
    monitor,
    camera,
    ...toolset,
    ...documentFeatures,
    transform,
    /** The local undo tool's settings and session; see `createLocalUndo`. */
    localUndo,
    fullscreen: guards.fullscreen,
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
    /** Self-describing operator registry and dispatcher shared by shortcuts, UI hosts, and debug tools. */
    operators,
    canvasInput,
    createShortcuts,
    setWorkerEnabled,
    restoreRenderer,
    undo: editGate.undo,
    redo: editGate.redo,
    visibleArea,
    boundsCorners
  };

  /**
   * The editor's keyboard shortcuts for this session; see `createPaintShortcuts`. `closePanel` closes the variant's
   * open panel or popover and returns whether one was open, so Escape closes it before cancelling work; the Android
   * shell's back button closes it too.
   */
  function createShortcuts(variant: {
    closePanel: () => boolean;
    /**
     * Opens the variant's menu. With it, a Back that finds nothing to close opens the menu, so the menu stays in
     * reach whatever is on screen: in the browser and in the Android shell app alike, where the Back then counts as
     * handled and the shell does not offer to exit. Without it the shell offers to exit, as before.
     */
    openMenu?: () => void;
  }) {
    const back = () => {
      if (variant.closePanel()) {
        return true;
      }

      variant.openMenu?.();
      return variant.openMenu !== undefined;
    };
    guards.nativeShell.onBack(back);
    guards.setPageBack(back);
    createPaintShortcuts({ closePanel: variant.closePanel, operators });
  }

  /**
   * Switches the execution mode unless a selection edit, preset upload or brush command must finish first. An engine
   * that is not ready cannot checkpoint, so it is restarted in the other mode from the saved document instead.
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
