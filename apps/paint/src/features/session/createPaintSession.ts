import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import type { Point } from '@app-game/paint-core/camera';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { createSignal, onCleanup } from 'solid-js';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { clearAbrBrush } from '../abr';
import { clearRoundBrush, createBrushSettingsEditor, createBrushTools } from '../brush';
import { createBrushLibrary, createBrushStorage } from '../brush-library';
import { createPaintCamera, createViewSize } from '../camera';
import { createColorWheelSettings } from '../color-wheel';
import { createRecentColors } from '../color';
import { createCoolorusSettings } from '../coolorus-wheel';
import { capturePaintErrors, createPaintTrace, installPaintDebug, paintFrameBreadcrumbsEnabled } from '../debug';
import { createDeveloperSettings } from '../developer';
import { createPaintEngine } from '../engine';
import { arrivalStorageWaitMs } from '../fresh-tab';
import { createImagePlacement } from '../layers';
import { createLayerThumbnails } from '../layer-thumbnails';
import { saveFile } from '../native-shell';
import { createPerformanceMonitor } from '../performance';
import { createPictures } from '../pictures';
import { createPenPressureProbe, createPressureCalibration } from '../pressure-calibration';
import { radialLayout } from '../radial-menu';
import { createStrokeRedraw } from '../stroke-redraw';
import { createAutoRestore } from './createAutoRestore';
import { createCanvasInput, createTouchHistory } from './createCanvasInput';
import { createDeviceGuards } from './createDeviceGuards';
import { boundsCorners, createDocumentFeatures, visibleAreaOf } from './createDocumentFeatures';
import { createEditGate } from './createEditGate';
import { createSessionCommands } from './createSessionCommands';
import { createSessionOverlays } from './createSessionOverlays';
import { createSessionTools } from './createSessionTools';
import { brushStudioControls, canvasControls, createBrushCheckpoints, documentControls, toolControls } from './sessionControls';
import { createSessionWindows } from './createSessionWindows';

/** Host configuration shared by all variants of the Paint session. */
export type PaintSessionOptions = {
  /** The variant's open panel, recorded with input recordings; omitted when the variant has none. */
  panel?: () => string | undefined;
  /**
   * The saved drawing to open, `paint-studio` by default: the one every variant shares. A feature demo passes a
   * name of its own, so trying it never touches the user's drawing.
   */
  storageName?: string;
  /** The primary standalone editor may expose its dev/test bridge. */
  debugBridge?: boolean;
};

/**
 * Opens one drawing under the calling Solid owner. The stage connects the engine after brush preparation is
 * registered. Disposing the owner stops the engine and releases the page listeners.
 *
 * The session blocks the context menu and browser page gestures, marks the editor with the current pointer type,
 * rejects palm touches near the pen, and restores a paused renderer. If Chrome loses pen hover, the session can
 * move the drawing to a fresh tab. The Android shell supplies pen hover and routes native Back through the
 * variant's shortcut handler to close its panel.
 */
export function createPaintSession(options: PaintSessionOptions = {}) {
  const { editor, setEditor, stage, setStage, canvas, setCanvas, cursor, setCursor } = createHostRefs();
  const { error, setError, restoreRenderer } = createAutoRestore(() => editGate.edit({ type: 'recover' }));
  const size = createViewSize(stage);
  const developer = createDeveloperSettings();
  const { library, tools } = createSessionBrushes(setError);
  const layerThumbnails = createLayerThumbnails();
  const trace = createSessionTrace(options.debugBridge);
  const flightEnabled = paintDebugEnabled && !!options.debugBridge;
  const engine = createPaintEngine({
    settings: developer,
    onError: setError,
    framesEnabled: () =>
      developer.performanceMonitor() ||
      flightEnabled ||
      (import.meta.env.DEV && !!trace && paintFrameBreadcrumbsEnabled()),
    observers: [layerThumbnails.observer],
    debug: trace?.observer,
    storageName: options.storageName,
    storageWaitMs: arrivalStorageWaitMs(),
    save: (blob, name) => void saveFile(blob, name).catch((cause: unknown) =>
      setError(engineError('failed', `${name} could not be saved: ${errorMessage(cause)}`, cause))
    )
  });
  const brushSettings = createBrushSettingsEditor({ tools, brush: tools.brush, library, engine });
  const brushCheckpoints = createBrushCheckpoints(brushSettings, tools.currentSelection);
  const monitor = createPerformanceMonitor({ enabled: developer.performanceMonitor, label: engine.mode, size });
  engine.events.on('frame', monitor.record);

  const camera = createPaintCamera({
    restored: () => engine.restored()?.camera, size, ready: engine.canEdit, send: engine.send,
    bounds: () => canvas()?.getBoundingClientRect(), puck: { size: radialLayout.puck, reach: radialLayout.reach }
  });
  const visibleArea = () => visibleAreaOf(camera.current(), size());
  const overlays = createSessionOverlays({
    engine, camera, size, cursor, tool: tools.tool, visibleArea,
    confirmTransform: () => void operators.dispatch('transform.confirm', undefined, { source: 'session' }),
    onError: setError
  });
  const { selection, selectionGuard, transform, localUndo, canStartEdit, finishes, activeModals } = overlays;
  engine.events.on('selection', selection.receive);

  const colorWheel = createColorWheelSettings();
  const recentColors = createRecentColors();
  const coolorus = createCoolorusSettings();
  const windows = createSessionWindows();
  const pressureCalibration = createPressureCalibration();
  const penPressure = createPenPressureProbe();
  const guards = createDeviceGuards({
    editor, canvas, engine, tools, camera, transform, localUndo, selection, developer,
    pressureCalibration, error, onError: setError, panel: () => options.panel?.(),
    flight: {
      enabled: flightEnabled,
      inspect: () => ({
        preset: tools.preset(),
        brush: tools.brush(),
        trace: trace?.read(),
        shell: guards.nativeShell.info()
      })
    }
  });
  if (guards.flightRecorder.enabled) {
    engine.events.on('frame', guards.flightRecorder.recordFrame);
    if (guards.nativeShell.client) {
      onCleanup(
        guards.nativeShell.client.handle('flightDump', ({ note }) => guards.flightRecorder.snapshot(note))
      );
    }
  }
  const editGate = createEditGate({
    engine, selection, transform: { cancel: transform.cancelAndWait, end: transform.end }, localUndo: { cancel: localUndo.cancelAndWait },
    active: activeModals, finishes,
    recorder: {
      command: (sent) => {
        guards.recorder.command(sent);
        guards.flightRecorder.command(sent);
      }
    }
  });

  const toolset = createSessionTools({
    engine, camera, size, cursor, visibleArea, selection, transform, localUndo, windows, library, tools,
    canStartEdit, edit: editGate.edit, runEdit: editGate.runEdit,
    selectLayer: (id) => void operators.dispatch('layer.select', { id }, { source: 'session' }),
    onError: setError
  });
  engine.onPrepare(toolset.uploads.restore);
  const documentFeatures = createDocumentFeatures({
    engine, camera, size, cursor, selection, tools, operate: editGate.operate, runEdit: editGate.runEdit, onError: setError
  });
  const pictures = createPictures({
    engine, frames: documentFeatures.frames, camera, size, visibleArea, runEdit: editGate.runEdit,
    addLayer: () => operators.dispatch('layer.add', undefined, { source: 'session' }),
    receive: (file) => void operators.dispatch('file.openPicture', { file }, { source: 'session' }),
    shell: guards.nativeShell
  });
  const commands = createSessionCommands({
    context: {
      ...editGate, ...toolset, ...documentFeatures, engine, ready: engine.ready, tool: tools.tool, tools, camera,
      brushSettings, brushCheckpoints, fullscreen: guards.fullscreen, selection, transform, localUndo, recentColors, windows,
      pictures,
      drawingConnection: {
        canSwitchWorker: () => !toolset.uploads.isBusy() && !engine.isCommandBusy(),
        setWorkerEnabled,
        retry: () => engine.restart(),
        canTakeOver: () => engine.storageLock() !== undefined,
        takeOver: engine.takeOver
      },
      pressureCalibration, developer, library
    },
    stage,
    guards,
    setError
  });
  const { operators, properties } = commands;
  const { touchHistory, canTouchHistory } = createTouchHistory(engine, editGate, operators);
  const strokeRedraw = createStrokeRedraw({
    brush: tools.brush,
    preset: tools.preset,
    redraw: (brush) => Promise.resolve(operators.dispatch('stroke.redraw', { brush }, { source: 'session' }))
  });
  const canvasInput = createCanvasInput({
    camera, size, stage, tools, engine, selection, selectionGuard, transform, localUndo, toolset, guards, developer,
    pressureCalibration, editGate, touchHistory, setCursor, painted: recentColors.paint, begun: strokeRedraw.begun
  });

  if (trace) {
    operators.observe(trace.recordOperator);
  }
  if (paintDebugEnabled && trace) {
    installPaintDebug(trace, {
      engine, canvas, error, hasClipboard: selection.hasClipboard, size, tool: tools.tool, camera: camera.current,
      brush: () => {
        const id = tools.preset();
        const { size: brushSize, color } = tools.brush();
        return { id, name: library.find(id)?.name, size: brushSize, color };
      },
      operators, properties
    });
  }

  const images = createImagePlacement({
    canPlace: canStartEdit,
    // On an empty view a picture is brought to be drawn over; over a drawing it becomes a part of it.
    place: async (file) => {
      const id = (await pictures.viewIsEmpty()) ? 'file.openPicture' : 'file.placeImage';
      void operators.dispatch(id, { file }, { source: 'session' });
    }
  });
  return {
    /** DOM bindings, device settings, floating windows and renderer recovery. */
    host: {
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
      /** Sets or clears the UI notice. Automatic recovery reacts to GPU loss through the edit gate. */
      setError,
      developer,
      size,
      monitor,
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
      restoreRenderer
    },
    /** The saved drawing, its engine connection, and the tools that inspect document state. */
    document: {
      ...documentControls(engine, documentFeatures, operators),
      /** Supplies layer pixel previews while a layer panel subscribes. */
      layerThumbnails,
      images,
      /** The framed picture in view that is being drawn over; see `createPictures`. */
      pictures: { front: pictures.front },
      hiddenLayer: toolset.hiddenLayer
    },
    /** The brush library, active tools, and shared color preferences. */
    tools: {
      ...toolControls(library, tools, brushSettings, toolset, operators),
      /** Remembers the Color panel's picker, harmony and gamut mask on this device. */
      colorWheel,
      /** Recent colors shared by the session's pickers and mixing palette. */
      recentColors,
      /** Persisted Coolorus preferences shared by every picker instance. */
      coolorus
    },
    /** Camera, modal previews, cursor and canvas gestures for the stage. */
    canvas: {
      ...canvasControls(camera, overlays, operators),
      /** Position of the hovering or drawing pointer in canvas CSS pixels while it is over the canvas. */
      cursor,
      blockCursor: toolset.blockCursor,
      cursorSize: toolset.cursorSize,
      /** Builds calibrated canvas input with optional touch gesture and navigation puck overrides. */
      input: canvasInput,
      /** Whether a two- or three-finger tap can undo, redo or close a modal preview. */
      canTouchHistory,
      /** Dispatches touch Undo or Redo. The optional callback runs when a history change commits. */
      touchHistory,
      visibleArea,
      boundsCorners
    },
    /** Dispatcher, property registry and shortcuts shared by all command sources. */
    commands: {
      ...commands,
      brushStudio: {
        ...brushStudioControls(brushSettings, brushCheckpoints, operators),
        /** The latest stroke on the drawing, following the edits of its brush; see `createStrokeRedraw`. */
        stroke: strokeRedraw
      }
    }
  };

  /**
   * Switches the execution mode after pending selection edits, uploads and brush commands. An engine that cannot
   * checkpoint is restarted in the other mode from the saved drawing.
   */
  function setWorkerEnabled(enabled: boolean) {
    const next = enabled ? 'worker' : 'main';
    if (!(engine.switchMode(next) || engine.restart(next))) {
      return false;
    }

    toolset.mixer.cancelPick();
    toolset.colorPicker.cancel();
    toolset.layerPicker.cancel();
    setCursor(undefined);
    camera.navigation.close();
    return true;
  }
}

/** A drawing session; see `createPaintSession`. */
export type PaintSession = ReturnType<typeof createPaintSession>;

/** Values that depend on host elements or are shared between input, error reporting, and the UI. */
function createHostRefs() {
  const [editor, setEditor] = createSignal<HTMLElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  const [cursor, setCursor] = createSignal<Point>();

  return { editor, setEditor, stage, setStage, canvas, setCanvas, cursor, setCursor };
}

function createSessionBrushes(onError: (error: PaintError) => void) {
  const storage = createBrushStorage({ onError });
  const library = createBrushLibrary({ storage, onError });
  const tools = createBrushTools({
    library, storage, onError: (message) => onError(brushError('restore', message)),
    clear: (brush) => brush.engine?.id === 'abr' ? clearAbrBrush(brush) : clearRoundBrush(brush)
  });
  return { library, tools };
}

function createSessionTrace(enabled: boolean | undefined) {
  const trace = paintDebugEnabled && enabled ? createPaintTrace(500, import.meta.env.DEV) : undefined;
  if (trace) {
    onCleanup(capturePaintErrors(window, trace.recordPageError));
  }
  return trace;
}
