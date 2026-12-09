import { documentOperations, opacityUpdateParams } from '@app-game/paint-core/operations/document';
import type { EditCommand } from './createEditGate';
import { boundsCorners } from './createDocumentFeatures';
import { assemblePaintFeatures, type PaintSessionOptions } from './sessionRecipe';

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
export function createPaintSession(options: PaintSessionOptions = {}) {
  const {
    setEditor, stage, setStage, canvas, setCanvas, error, setError, cursor, setCursor,
    developer, library, tools, brushSettings, engine, selection, editGate, size, monitor, camera, toolset, documentFeatures,
    transform, localUndo, guards, colorWheel, recentColors, coolorus, layerThumbnails, windows,
    pressureCalibration, penPressure, properties, operators, canvasInput, restoreRenderer, visibleArea, createShortcuts
  } = assemblePaintFeatures(options);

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
    tools,
    /**
     * The session's one editor of the current brush's document, which the brush studio and the
     * `brush.setting[<id>]` properties share; see `createBrushSettingsEditor`.
     */
    brushSettings,
    brush: tools.brush,
    tool: tools.tool,
    engine,
    ready: engine.ready,
    selection,
    edit,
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
    /** Live scalar and keyed layer properties shared by the variant and debug tools. */
    properties,
    /** Self-describing operator registry and dispatcher shared by shortcuts, UI hosts, and debug tools. */
    operators,
    canvasInput,
    createShortcuts,
    setWorkerEnabled,
    restoreRenderer,
    undo,
    redo: editGate.redo,
    visibleArea,
    boundsCorners
  };

  /**
   * Switches the execution mode unless a selection edit, preset upload or brush command must finish first. An engine
   * that is not ready cannot checkpoint, so it is restarted in the other mode from the saved document instead.
   */
  /** Compatibility for hosts that still express opacity and Undo as low-level document commands. */
  function edit(command: EditCommand) {
    if (command.type === 'undo') {
      return undo();
    }

    if (command.type === 'layer') {
      const opacity = opacityUpdateParams(command.action);
      if (opacity) {
        return operators.dispatch(documentOperations.opacity.id, opacity, { source: 'session' });
      }
    }

    return editGate.edit(command);
  }

  /** Dispatches Undo with the same modal policy as a shortcut or a part. */
  function undo() {
    return operators.dispatch(documentOperations.undo.id, undefined, { source: 'session' });
  }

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
