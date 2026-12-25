import { blockEraserSize, isBlockEraser } from '@app-game/abr-brush/blockEraser';
import { record } from '@app-game/abr-brush/form';
import { worldToScreen, type Camera, type Point, type ViewSize } from '@app-game/paint-core/camera';
import { supportsPaintSymmetry } from '@app-game/paint-core/symmetry';
import { ok } from 'neverthrow';
import { createEffect, flush, latest, untrack, type Accessor } from 'solid-js';
import { isBrushSlot, paintsSelection, type ToggleTool } from '../../shared/paintTools';
import type { PaintError } from '../../shared/errors';
import { createBrushAdjust, createMixerBrush, type createBrushTools, type PaintTool } from '../brush';
import {
  createPresetUploads,
  createRecentPresets,
  presetErases,
  type createBrushLibrary
} from '../brush-library';
import { createCanvasColorPicker } from '../color';
import type { PaintEngine } from '../engine';
import { createFill } from '../fill';
import { createGradient } from '../gradient';
import { createHiddenLayerGuard, paintTarget } from '../hidden-layer';
import { createLayerPicker } from '../layers';
import type { LocalUndo } from '../local-undo';
import { createQuickShape } from '../quickshape';
import type { Selection } from '../selection';
import type { Transform } from '../transform';
import type { EditGate } from './createEditGate';
import type { createSessionWindows } from './createSessionWindows';

/**
 * Drawing-tool controllers, brush/preset/color wiring, tool-switching commands, and cursor/tool predicates for one
 * session.
 *
 * Groups the controllers that coordinate around the active tool and brush (`uploads`, `mixer`,
 * `brushAdjust`, `colorPicker`, `layerPicker`, `recentPresets`, `fill`, `gradient`, `hiddenLayer`, `quickShape`) together with the
 * cross-controller tool commands (`chooseTool`, `toggleTool`, `usePreset`, `loadColor`, `setColor`, `rememberTools`,
 * `chooseLocalUndo`, `toggleTransform`). Also returns from `fill` or `gradient` to `lasso` whenever the selection
 * clears outside an active transform. Must be created within a Solid owner.
 */
export function createSessionTools(options: {
  engine: Pick<
    PaintEngine,
    'canEdit' | 'isDrawing' | 'isCommandBusy' | 'putResources' | 'runBrushCommand' | 'pickColor' | 'layersAt'
  > & { state: () => ReturnType<PaintEngine['state']> };
  camera: { camera: () => Camera; current: () => Camera };
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  visibleArea: () => { left: number; top: number; width: number; height: number };
  selection: Pick<Selection, 'busy' | 'isBusy' | 'selected' | 'tool' | 'setTool' | 'cancel'>;
  transform: Pick<Transform, 'active' | 'start' | 'end'>;
  localUndo: { settings: () => ReturnType<LocalUndo['settings']> };
  windows: Pick<ReturnType<typeof createSessionWindows>, 'open'>;
  library: ReturnType<typeof createBrushLibrary>;
  tools: ReturnType<typeof createBrushTools>;
  /** Shared preview admission, including in-flight Apply and Cancel. */
  canStartEdit: () => boolean;
  edit: EditGate['edit'];
  runEdit: EditGate['runEdit'];
  /** Makes a layer picked from the canvas active. */
  selectLayer: (id: string) => void;
  onError: (error: PaintError) => void;
}) {
  const { tools, library, engine, camera, selection, transform, localUndo, windows } = options;
  const { brush, tool } = tools;

  const uploads = createPresetUploads({
    resources: async (preset) => {
      const edited = tools.editedResources(preset.id);
      return edited ? ok([...edited]) : library.resources(preset);
    },
    upload: engine.putResources,
    canChange: canChangeBrush,
    dispatch: () => tools.writes.dispatch('engine'),
    select: tools.selectPreset,
    inUse: tools.presets,
    onUnavailable(preset, error) {
      tools.abandonPreset(preset.id);
      options.onError(error);
    },
    loaded: tools.loaded
  });

  const mixer = createMixerBrush({
    brush,
    tool,
    run: engine.runBrushCommand,
    canRun: () => canChangeBrush() && !uploads.isBusy(),
    onError: options.onError
  });

  const brushAdjust = createBrushAdjust({
    brush,
    update: tools.updateBrush,
    available: () => paintsWithBrush() && !transform.active() && canChangeBrush()
  });

  const colorPicker = createCanvasColorPicker({
    paints: paintsColor,
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    pick: engine.pickColor,
    // A stroke in progress also moves the cursor; Alt pressed during it does not preview.
    hovered: () => (engine.isDrawing() ? undefined : options.cursor()),
    current: () => brush().color,
    apply: (color) => tools.updateBrush({ color }),
    onError: options.onError
  });

  const layerPicker = createLayerPicker({
    find: engine.layersAt,
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    activeId: () => latest(engine.state).activeId,
    select: options.selectLayer,
    onError: options.onError
  });

  const fill = createFill({
    active: () => tool() === 'fill',
    color: () => brush().color,
    area: options.visibleArea,
    canFill: options.canStartEdit,
    send: options.edit
  });

  const gradient = createGradient({
    active: () => tool() === 'gradient',
    colors: () => ({ foreground: brush().color, background: brush().backgroundColor ?? '#ffffff' }),
    area: options.visibleArea,
    selected: selection.selected,
    canDraw: options.canStartEdit,
    send: options.edit,
    runEdit: options.runEdit
  });

  const hiddenLayer = createHiddenLayerGuard({
    paints: paintsWithBrush,
    layer: () => paintTarget(engine.state())
  });

  const quickShape = createQuickShape({ send: options.edit, camera: camera.current });

  const recentPresets = createRecentPresets({
    current: tools.preset,
    exists: (id) => library.find(id) !== undefined
  });

  createEffect(
    () => paintsSelection(tool()) && !selection.selected() && !transform.active(),
    (unselected) => {
      if (unselected) {
        untrack(() => tools.chooseTool('lasso'));
      }
    }
  );

  /** A preset that erases switched the brush to the eraser, and no tool was chosen by itself since. */
  let passedEraser = false;
  /** The tool chosen while a selection edit ran, which no tool switch may interrupt. */
  let requestedTool: PaintTool | undefined;

  createEffect(selection.busy, (busy) => {
    if (busy || requestedTool === undefined) {
      return;
    }

    const next = requestedTool;
    requestedTool = undefined;
    untrack(() => chooseTool(next));
  });

  return {
    uploads,
    mixer,
    brushAdjust,
    colorPicker,
    layerPicker,
    fill,
    gradient,
    hiddenLayer,
    quickShape,
    recentPresets,
    chooseTool,
    chooseLocalUndo,
    toggleTransform,
    choosePreset,
    usePreset,
    rememberTools,
    loadColor,
    setColor,
    setClear,
    toggleTool,
    canChangeBrush,
    selectionTool,
    paintsWithBrush,
    supportsSymmetry,
    masksWithBrush,
    blockCursor,
    cursorSize
  };

  /** Brush settings may change: no stroke, selection edit, or brush command is running. */
  function canChangeBrush() {
    return engine.canEdit() && !selection.isBusy() && !engine.isDrawing() && !engine.isCommandBusy();
  }

  /** The active tool when it works with the selection: the lasso, or the fill or gradient inside the selection. */
  function selectionTool() {
    const current = tool();
    return current === 'lasso' || paintsSelection(current) ? current : undefined;
  }

  /**
   * Switches tools, applying a transform in progress. The selection stays, so brushes, the fill and the gradient work
   * inside it; a lasso gesture in progress is cancelled. The fill and the gradient work only inside a selection, so
   * without one they are refused. A tool chosen while a selection edit runs takes over once the edit settles.
   */
  function chooseTool(next: PaintTool) {
    passedEraser = false;
    if (transform.active()) {
      void transform.end();
    }

    if (selection.isBusy()) {
      requestedTool = next;
      return;
    }

    if (next === tool()) {
      return;
    }

    if (paintsSelection(next) && !selection.selected()) {
      return;
    }

    mixer.cancelPick();
    colorPicker.cancel();
    layerPicker.cancel();
    selection.cancel();
    tools.chooseTool(next);
  }

  /**
   * Chooses the local undo and opens its window, which holds the tool's settings, Apply and Cancel: the one control
   * a variant without a place for them needs; see `SessionWindows`.
   */
  function chooseLocalUndo() {
    chooseTool('local-undo');
    windows.open('local-undo');
  }

  /** Starts transforming the selection or the active layer, or applies the transform in progress. */
  function toggleTransform(requestId?: string) {
    if (transform.active()) {
      return transform.end(requestId);
    }

    mixer.cancelPick();
    colorPicker.cancel();
    layerPicker.cancel();
    return transform.start(requestId);
  }

  /** Uploads a preset's images if needed and makes the brush tool `slot`, the active one by default, use it. */
  async function choosePreset(id: string, slot = tools.slot()) {
    const preset = library.find(id);
    if (!preset) {
      return;
    }

    mixer.cancelPick();
    colorPicker.cancel();
    layerPicker.cancel();
    const chosen = await uploads.choose(preset, slot);
    if (chosen.isErr() && chosen.error.kind !== 'aborted') {
      options.onError(chosen.error);
    }

    return chosen;
  }

  /**
   * Paints with the clear color, or with the brush's color again; by default the other of the two. It is a color of the
   * brush, so turning it on also leaves any other tool for the brush. Ignored while the brush cannot erase.
   */
  function setClear(on = !tools.paintsClear()) {
    if (on && !tools.canClear()) {
      return;
    }

    if (on && tool() !== 'brush') {
      chooseTool('brush');
    }

    tools.setClear(on);
  }

  /** Changes the painting color, leaving only the eraser for the brush. Does not load the Mixer Brush reservoir. */
  function setColor(color: string) {
    if (tool() === 'eraser') {
      chooseTool('brush');
    }

    tools.updateBrush({ color });
  }

  /**
   * Toggles a tool back to the previous brush slot. Fill without a selection chooses the lasso and returns false,
   * allowing the caller to explain the required selection. Local undo also opens its settings window.
   */
  function toggleTool(next: ToggleTool) {
    if (tool() === next) {
      chooseTool(next === 'eraser' ? 'brush' : tools.slot());
      return true;
    }

    if (paintsSelection(next) && !selection.selected()) {
      chooseTool('lasso');
      return false;
    }

    if (next === 'local-undo') {
      chooseLocalUndo();
    } else {
      chooseTool(next);
    }

    return true;
  }

  /**
   * Loads the brush with `color`, as from a mixing palette: the fill and the gradient keep their tool and use it,
   * other tools switch to the brush; a Mixer Brush preset also fills its reservoir with it.
   */
  function loadColor(color: string) {
    if (tool() !== 'brush' && !paintsSelection(tool())) {
      chooseTool('brush');
    }

    tools.updateBrush({ color });
    // The Mixer Brush command reads the brush's color, written just now.
    flush();
    if (mixer.available()) {
      void mixer.command('load');
    }
  }

  /**
   * Paints with preset `id`: the eraser keeps erasing with it, other tools switch to the brush. A preset that erases,
   * as the built-in Eraser, switches to the eraser instead, rather than turning the brush into an eraser. The next
   * preset that paints then goes back to the brush: going down a list of brushes, passing the Eraser must not make the
   * rest of them erase.
   */
  function usePreset(id: string) {
    const preset = library.find(id);
    const erases = !!preset && presetErases(preset);
    const slot = erases || (tool() === 'eraser' && !passedEraser) ? 'eraser' : 'brush';
    if (tool() !== slot) {
      chooseTool(slot);
      passedEraser = slot === 'eraser';
    }

    return choosePreset(id, slot);
  }

  /**
   * Remembers the tools as they are now: the tool and the selection tool, the brush's and the eraser's presets with
   * their settings, and the colors. The returned function puts them back, first uploading a preset's images again
   * where a brush tool has changed presets since; it cancels a color or paint pick in progress.
   */
  function rememberTools() {
    const saved = tools.snapshot();
    const savedSelectionTool = selection.tool();
    return async () => {
      for (const slot of ['brush', 'eraser'] as const) {
        const preset = library.find(saved.slots[slot].preset);
        if (preset && preset.id !== tools.snapshot().slots[slot].preset) {
          await uploads.choose(preset, slot);
        }
      }

      if (selection.tool() !== savedSelectionTool) {
        selection.setTool(savedSelectionTool);
      }

      mixer.cancelPick();
      colorPicker.cancel();
      layerPicker.cancel();
      tools.restoreSnapshot(saved);
    };
  }

  /**
   * The tool paints color, so Alt/Option-click picks a color: the fill, gradient, and round presets and ABR Brush
   * or Pencil presets. ABR erasers keep Alt for erasing to history, and the Mixer Brush for loading paint.
   */
  function paintsColor() {
    if (paintsSelection(tool())) {
      return true;
    }

    if (tool() !== 'brush') {
      return false;
    }

    const abrTool = record(record(record(brush().engine?.settings).values).tool).type;
    return brush().engine?.id !== 'abr' || abrTool === 'PbTl' || abrTool === 'PcTl';
  }

  /** The active tool paints with a brush: the brush or the eraser. */
  function paintsWithBrush() {
    return isBrushSlot(tool());
  }

  /** The local undo marks its area with the mask brush, which shows its own cursor. */
  function masksWithBrush() {
    return tool() === 'local-undo' && localUndo.settings().mode === 'brush';
  }

  /** The current tool paints symmetric copies. */
  function supportsSymmetry() {
    return supportsPaintSymmetry(brush()) && paintsWithBrush();
  }

  /** The brush is an ABR block eraser, which erases a fixed square in screen pixels. */
  function blockCursor() {
    return brush().engine?.id === 'abr' && isBlockEraser(record(record(brush().engine?.settings).values).tool);
  }

  /** The brush cursor's diameter in screen pixels. */
  function cursorSize() {
    return blockCursor() ? blockEraserSize : Math.max(2, brush().size * camera.camera().zoom);
  }
}

/** Drawing tools, presets, color picker, and tool-switching commands; see {@link createSessionTools}. */
export type SessionTools = ReturnType<typeof createSessionTools>;
