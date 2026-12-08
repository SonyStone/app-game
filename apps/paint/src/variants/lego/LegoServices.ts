import { createContext, createMemo, createSignal } from 'solid-js';
import { maxBrushSize } from '../../features/brush';
import { type BrushPreset } from '../../features/brush-library';
import { drawnResources } from '../../features/brush-library/drawnResources';
import { createBrushSettingsEditor } from '../../features/brush/createBrushSettingsEditor';
import { createOwnBrushes } from '../../features/brush/createOwnBrushes';
import { hexToWheel, wheelToHex, type WheelColor } from '../../features/color-wheel';
import { hexToHsv, hsvToHex, type Hsv } from '../../features/color/hsv';
import { layerPanelServices } from '../../features/layers/layerPanelServices';
import type { PaintSession } from '../../features/session';
import { createLegoOperators } from './legoOperators';
import { deviceCell } from './options';
import type { WorkspaceControls } from './workspaces';

/**
 * Creates the LEGO capability facade once under the studio owner and registers LEGO host operators on
 * `session.operators` (automatically unregistered when this owner disposes). Scalar memos stop unrelated brush
 * changes at this boundary. Parts read state from this facade and execute user actions via `services.operators`.
 *
 * `openBrushStudio` is what the "Brush settings" part runs. `openPen` opens the brush studio on its Pen page, where
 * the pen's pressure lives, with the calibration steps started when `measure`. `options` are the editor's own options,
 * which the "Options" part opens (see `PartsTray`): the grid's cell in use, choosing one, opening the sheet, and the
 * workspaces the Workspace part switches between, absent where the host keeps a single board.
 */
export function createLegoServices(
  session: PaintSession,
  openBrushStudio: () => void = () => {},
  openPen: (measure: boolean) => void = () => {},
  openAbr?: () => void,
  options: {
    cell: () => number;
    setCell: (cell: number) => void;
    open: () => void;
    editLayout?: () => void;
    workspaces?: WorkspaceControls;
  } = {
    cell: deviceCell,
    setCell: () => {},
    open: () => {},
    editLayout: () => {}
  }
) {
  session.operators.register(
    createLegoOperators({
      openBrushStudio,
      openPen,
      openAbr,
      openOptions: options.open,
      editLayout: options.editLayout ?? (() => {}),
      setCell: options.setCell,
      workspaces: options.workspaces
    })
  );

  const color = createMemo(() => session.brush().color);
  const background = createMemo(() => session.brush().backgroundColor ?? '#ffffff');
  const size = createMemo(() => session.brush().size);
  const opacity = createMemo(() => session.brush().opacity);
  const maxSize = createMemo(() => maxBrushSize(session.brush()));
  const tool = createMemo(session.tool);
  const preset = createMemo(session.tools.preset);
  const hsv = createMemo<Hsv>((previous) =>
    previous && hsvToHex(previous) === color() ? previous : hexToHsv(color(), previous)
  );
  const [intent, setIntent] = createSignal<WheelColor>();
  const wheel = createMemo<WheelColor>((previous) => {
    const requested = intent();
    const hex = color();
    const kept = requested && wheelToHex(requested) === hex ? requested : previous;
    return kept && wheelToHex(kept) === hex ? kept : hexToWheel(hex, kept);
  });

  const symmetryMode = createMemo(() => session.symmetry.symmetry().mode);
  const settings = createBrushSettingsEditor(session);
  const own = createOwnBrushes({ library: session.library, tools: session.tools, choose: session.usePreset });
  const layers = layerPanelServices(session);

  return {
    /** Session and LEGO-host operator dispatcher for part actions. */
    operators: session.operators,
    brushEditor: settings,
    brush: { size, opacity, maxSize },
    color: {
      value: color,
      background,
      hsv,
      recent: session.recentColors,
      coolorus: session.coolorus,
      oklch: {
        wheel,
        /** Preserves OKLCH hue/chroma intent across black/white while dispatching `color.set`. */
        edit(next: WheelColor) {
          setIntent(next);
          void session.operators.dispatch('color.set', { color: wheelToHex(next) }, { source: 'part' });
        },
        ...session.colorWheel
      }
    },
    tools: {
      current: tool,
      preset,
      /**
       * The eraser's mode: erasing with the current brush (`clear`) or with its own preset (`preset`); see
       * `createBrushTools`. `canClear` tells whether the brush can erase at all, and `erasesWithBrush` whether it does.
       */
      eraserMode: session.tools.eraserMode,
      canClear: session.tools.canClear,
      erasesWithBrush: session.tools.erasesWithBrush
    },
    /** History buttons reflect the latest engine report. Shortcuts can post before the next report arrives. */
    history: {
      canUndo: () => session.ready() && session.engine.state().canUndo,
      canRedo: () => session.ready() && session.engine.state().canRedo
    },
    /** The File menu and sheet enable their document commands after engine preparation. */
    files: { ready: session.ready },
    windows: { isOpen: session.windows.isOpen },
    /**
     * The pen's pressure curve state: the device's calibration curve (straight while uncalibrated), the raw pressure of
     * the pen on the brush studio's pad, and the pressures drawn there (`session.penPressure`).
     */
    pen: {
      curve: session.pressureCalibration.curve,
      calibrated: () => !!session.pressureCalibration.calibration(),
      marker: session.penPressure.marker,
      measured: session.penPressure.measured
    },
    symmetry: { mode: symmetryMode },
    quickShape: { enabled: createMemo(() => session.quickShape.settings().enabled) },
    presets: {
      /** The brushes that can be chosen: the library's, less those being deleted. */
      all: () => session.library.presets().filter((preset) => !own.deleting().has(preset.id)),
      /** The library's brushes, those being deleted included, as the brush library lists them. */
      listed: session.library.presets,
      /** A preset's images for its sample as it draws now, the images of its edit in the studio included. */
      resources: (preset: BrushPreset) => drawnResources(session.library, session.tools.editedResources, preset),
      /** `preset` as it draws now, with its changes and its edit in the studio; see `asDrawn`. Reactive. */
      drawn: session.tools.asDrawn,
      /** Whether preset `id` differs from its saved state; reactive. */
      modified: session.tools.modified,
      recent: () => [preset(), ...session.recentPresets.recent(7)],
      /** Renaming and undoable deleting of the user's own brushes; see `createOwnBrushes`. */
      own
    },
    /** The canvas view state: zoom (1 is 100%), rotation in radians, and fullscreen active flag. */
    view: {
      zoom: createMemo(() => session.camera.camera().zoom),
      angle: createMemo(() => session.camera.camera().angle),
      fullscreen: { active: session.fullscreen.isActive }
    },
    transform: { active: session.transform.active },
    layers: {
      wantThumbnails: layers.wantThumbnails,
      thumbnail: layers.thumbnail,
      state: layers.state,
      ready: layers.ready,
      maskView: layers.maskView
    },
    options: {
      cell: options.cell,
      workspaces: options.workspaces
    }
  };
}

/** The inferred capabilities keep their contracts tied to the session and feature factories. */
export type LegoServices = ReturnType<typeof createLegoServices>;

/** One studio scope. Only PartFrame and definition bindings read this context. */
export const LegoServicesContext = createContext<LegoServices>();
