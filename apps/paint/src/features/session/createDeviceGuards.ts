import { createEventListener } from '@solid-primitives/event-listener';
import type { Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import { createContextMenuBlock } from '../../shared/ui/createContextMenuBlock';
import { createPageGestureGuard } from '../../shared/ui/createPageGestureGuard';
import { createPenButtonCapture } from '../../shared/ui/createPenButtonCapture';
import { createPointerTypeAttribute } from '../../shared/ui/createPointerTypeAttribute';
import type { createBrushTools } from '../brush';
import type { createPaintCamera } from '../camera';
import type { createDeveloperSettings } from '../developer';
import type { PaintEngine } from '../engine';
import { arrivedByMove, createFreshTab } from '../fresh-tab';
import { createGpuWarmup } from '../gpu-warmup';
import { createInkTrail } from '../ink-trail';
import type { LocalUndo } from '../local-undo';
import { createNativeShell } from '../native-shell';
import { createPalmRejection, createPalmRejectionSettings } from '../palm-rejection';
import { createPenHover } from '../pen-hover';
import type { createPressureCalibration } from '../pressure-calibration';
import { createFlightRecorder, createInputRecorder } from '../recording';
import type { Selection } from '../selection';
import type { Transform } from '../transform';
import { createFullscreenToggle } from './createFullscreenToggle';

/**
 * Page, device, and pen-input guards shared by every Paint variant.
 *
 * Installs fullscreen, pointer-type attributes, context-menu blocking, browser back/gesture interception, pen hover
 * tracking, input recording, palm rejection with camera retraction, fresh-tab recovery, provisional ink trail, and
 * GPU hover warmup.
 *
 * Window capture-listener order is deliberate:
 * 1. `penHover` runs first without stopping propagation so hoverless pen presses are recognized immediately.
 * 2. `recorder` runs before `palm` so input recordings still capture touches that palm rejection suppresses.
 * 3. `palm` runs before `touchCameras` and canvas listeners so rejected palm touches never move the view.
 *
 * Must be created within a Solid owner.
 */
export function createDeviceGuards(options: {
  editor: Accessor<HTMLElement | undefined>;
  canvas: Accessor<HTMLCanvasElement | undefined>;
  engine: Pick<
    PaintEngine,
    'ready' | 'canEdit' | 'isDrawing' | 'transaction' | 'state' | 'send' | 'exportFile' | 'moveOut'
  >;
  tools: Pick<ReturnType<typeof createBrushTools>, 'tool' | 'brush' | 'preset'>;
  camera: Pick<ReturnType<typeof createPaintCamera>, 'camera' | 'current' | 'navigate'>;
  transform: Pick<Transform, 'active'>;
  localUndo: Pick<LocalUndo, 'open'>;
  selection: Pick<Selection, 'selected' | 'busy' | 'drawing'>;
  developer: Pick<ReturnType<typeof createDeveloperSettings>, 'inkTrail' | 'warmGpu'>;
  pressureCalibration: Pick<ReturnType<typeof createPressureCalibration>, 'mapPressure'>;
  error: Accessor<PaintError | undefined>;
  onError: (error: PaintError) => void;
  panel?: () => string | undefined;
  /** Enables the always-on debug flight recorder (`paintDebugEnabled`). */
  flight?: {
    enabled: boolean;
    inspect?: () => Record<string, unknown>;
  };
}) {
  const { engine, tools, camera, transform, localUndo, selection, developer, pressureCalibration } = options;

  const fullscreen = createFullscreenToggle(options.editor, options.onError);
  createPointerTypeAttribute(options.editor);
  createPenButtonCapture(options.editor);
  createContextMenuBlock();

  /** What a Back gesture kept by the page invokes, registered by `createShortcuts`. */
  let pageBack: (() => void) | undefined;
  createPageGestureGuard(() => pageBack?.());

  const palmSettings = createPalmRejectionSettings();
  // Before palm rejection so the press that finds the pen without hover is guarded in the same event.
  const penHover = createPenHover({ trustRemembered: !arrivedByMove() });
  const nativeShell = createNativeShell();

  const observeState = () => ({
    ready: engine.ready(),
    tool: tools.tool(),
    brush: {
      preset: tools.preset(),
      size: tools.brush().size,
      opacity: tools.brush().opacity,
      color: tools.brush().color
    },
    panel: options.panel?.(),
    camera: camera.camera(),
    transforming: transform.active(),
    selection: { selected: selection.selected(), busy: selection.busy(), drawing: selection.drawing() },
    document: {
      layers: engine.state().layers.length,
      activeId: engine.state().activeId,
      canUndo: engine.state().canUndo,
      canRedo: engine.state().canRedo
    },
    error: options.error()?.message,
    palmRejection: palmSettings.settings(),
    penHovers: penHover.hovers() ?? null
  });

  // Before palm rejection so recordings keep ignored touches, and after palmSettings/penHover so observe reads them cleanly.
  const recorder = createInputRecorder({
    exportFile: engine.exportFile,
    observe: observeState
  });
  const flightRecorder = createFlightRecorder({
    enabled: options.flight?.enabled ?? false,
    observe: observeState,
    inspect: options.flight?.inspect
  });

  /** The view when each touch still down landed, in landing order, for `palm.onRetract`. */
  const touchCameras = new Map<number, ReturnType<typeof camera.current>>();
  const palmOptions = palmSettings.settings;
  const hoverless = () => {
    const mode = palmOptions().hoverless;
    return mode === 'on' || (mode === 'auto' && penHover.hovers() === false);
  };
  const palm = createPalmRejection({
    enabled: () => palmOptions().enabled,
    hand: () => palmOptions().hand,
    tolerance: () => palmOptions().tolerance,
    linger: () => (hoverless() ? palmOptions().liftLinger : palmOptions().linger),
    before: () => (hoverless() ? palmOptions().before : 0),
    // A palm taken back puts the view back where it was when the earliest of them landed.
    onRetract: (pointerIds) => {
      const cameras = pointerIds.flatMap((id) => touchCameras.get(id) ?? []);
      if (cameras[0]) {
        camera.navigate(cameras[0]);
      }
    }
  });

  createEventListener(
    window,
    'pointerdown',
    (event) => {
      if (event.pointerType === 'touch') {
        touchCameras.set(event.pointerId, camera.current());
      }
    },
    { capture: true, passive: true }
  );
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => touchCameras.delete(event.pointerId), {
    capture: true,
    passive: true
  });

  const freshTab = createFreshTab({
    // The shell replays the pen hover the WebView loses, and a new tab means nothing there.
    lostContacts: () => (nativeShell.active ? 0 : penHover.lostContacts()),
    // A transform, local undo, or active preview transaction lives in this engine only.
    idle: () =>
      engine.canEdit() &&
      !engine.isDrawing() &&
      !engine.transaction() &&
      !transform.active() &&
      !localUndo.open() &&
      !selection.drawing(),
    moveOut: engine.moveOut
  });

  const inkTrail = createInkTrail({
    canvas: options.canvas,
    enabled: developer.inkTrail,
    mapPressure: pressureCalibration.mapPressure,
    zoom: () => camera.current().zoom
  });

  const warmup = createGpuWarmup({
    enabled: () => developer.warmGpu() && engine.canEdit(),
    send: engine.send
  });

  return {
    fullscreen,
    palmSettings,
    penHover,
    nativeShell,
    recorder,
    flightRecorder,
    palm,
    freshTab,
    inkTrail,
    warmup,
    /** Registers the handler invoked when a browser Back gesture is kept by the page. */
    setPageBack(handler: (() => void) | undefined) {
      pageBack = handler;
    }
  };
}

/** Page and device guards for one session; see {@link createDeviceGuards}. */
export type DeviceGuards = ReturnType<typeof createDeviceGuards>;
