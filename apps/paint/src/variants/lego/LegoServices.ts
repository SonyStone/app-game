import { createContext, createMemo, createSignal } from 'solid-js';
import { createOwnBrushes } from '../../features/brush';
import { type BrushPreset, createFavoritePresets, drawnResources, recentBrushes } from '../../features/brush-library';
import { hexToHsv, hexToWheel, type Hsv, hsvToHex, wheelToHex, type WheelColor } from '../../features/color';
import { dispatchPropertyWrite } from '../../features/operators';
import { path } from '../../features/properties';
import type { PaintSession } from '../../features/session';
import { createLegoOperators } from './legoOperators';
import type { Point, Span } from './board';
import {
  defaultAccent,
  defaultCorners,
  defaultLuminance,
  deviceCell,
  type BrushPanelLook,
  type LegoAccent,
  type LegoCorners
} from './options';
import type { CatalogTarget } from './PartsTray';
import type { WorkspaceControls } from './workspaces';

/**
 * Creates the LEGO capability facade once under the studio owner and registers LEGO host operators on
 * `session.commands.operators` (automatically unregistered when this owner disposes). Parts read and edit the
 * session's properties through its one registry (`properties`), whose handles are memos, so an unrelated brush change
 * stops at them; the other groups hold what no property covers: picker intent, presets, document state, tool modes
 * and workspace controls. Parts run user actions via `services.operators`.
 *
 * `openBrushStudio` is what the "Brush settings" part runs. `openPen` opens the brush studio on its Pen page, where
 * the pen's pressure lives, with the calibration steps started when `measure`. `options` are the editor's own options,
 * which the "Menu" part opens (see `PartsTray`): the grid's cell in use, choosing one, opening the sheet, and the
 * workspaces the Workspace part switches between, absent where the host keeps a single board.
 */
export function createLegoServices(
  session: LegoSession,
  openBrushStudio: () => void = () => {},
  openPen: (measure: boolean) => void = () => {},
  openAbr?: () => void,
  options: {
    cell: () => number;
    setCell: (cell: number) => void;
    luminance?: () => number;
    setLuminance?: (luminance: number) => void;
    accent?: () => LegoAccent;
    setAccent?: (accent: LegoAccent) => void;
    corners?: () => LegoCorners;
    setCorners?: (corners: LegoCorners) => void;
    open: () => void;
    openCatalog?: (target: CatalogTarget) => void;
    editLayout?: () => void;
    exitEdit?: () => void;
    /** Whether the board is hidden for Zen mode; reactive. */
    zen?: () => boolean;
    /** Where over the drawing the open pen menu was called, in CSS pixels of the canvas; reactive. */
    penPoint?: () => Point | undefined;
    toggleZen?: () => void;
    togglePenMenu?: () => void;
    workspaces?: WorkspaceControls;
    /** Whether a part of `kind` already lies on the current board; reactive. */
    onBoard?: (kind: string) => boolean;
    /** Places a new part of `kind` (and optional `span`, defaulting to its catalog span) on a free spot on the board. */
    placePart?: (kind: string, span?: Span) => void;
    /** Puts a part of `kind` on the board, or takes it off again. */
    togglePart?: (kind: string) => void;
    /** What the brushes open in while the brush panel is on trial; see `BrushPanel`. */
    brushPanel?: { look: () => BrushPanelLook | undefined; choose: (look: BrushPanelLook | undefined) => void };
    /** Whether the open popup stays beside the drawing; reactive. */
    popupKept?: () => boolean;
    /** Whether the open popup was called to the pen and lies over the place it works at; reactive. */
    popupAtPen?: () => boolean;
    /** Keeps the open popup beside the drawing until it is closed. */
    keepPopup?: () => void;
  } = {
    cell: deviceCell,
    setCell: () => {},
    luminance: () => defaultLuminance,
    setLuminance: () => {},
    accent: () => defaultAccent,
    setAccent: () => {},
    corners: () => defaultCorners,
    setCorners: () => {},
    open: () => {},
    openCatalog: () => {},
    editLayout: () => {},
    exitEdit: () => {}
  }
) {
  const { operators, properties } = session.commands;
  const { brushTools, library } = session.tools;
  operators.register(
    createLegoOperators({
      openBrushStudio,
      openPen,
      openAbr,
      openOptions: options.open,
      openCatalog: options.openCatalog ?? (() => {}),
      editLayout: options.editLayout ?? (() => {}),
      exitEdit: options.exitEdit ?? (() => {}),
      toggleZen: options.toggleZen,
      togglePenMenu: options.togglePenMenu,
      setCell: options.setCell,
      setLuminance: options.setLuminance,
      setAccent: options.setAccent,
      setCorners: options.setCorners,
      workspaces: options.workspaces
    })
  );

  const colorValue = properties.bind(path.color.value);
  const color = colorValue.read;
  const tool = createMemo(session.tools.tool);
  const preset = createMemo(brushTools.preset);
  const hsv = createColorIntent(color, hexToHsv, hsvToHex);
  const oklch = createColorIntent(color, hexToWheel, wheelToHex);

  const own = createOwnBrushes({
    library: {
      find: library.find,
      update: (id, patch) => {
        if (patch.name !== undefined) {
          void operators.dispatch('brush.managePreset', { action: 'rename', id, name: patch.name }, { source: 'part' });
        }
      }
    },
    tools: {
      preset: brushTools.preset,
      abandonPreset: (id) => {
        void operators.dispatch('brush.managePreset', { action: 'abandon', id }, { source: 'part' });
      },
      deletePreset: (id) => {
        void operators.dispatch('brush.managePreset', { action: 'delete', id }, { source: 'part' });
      }
    },
    choose: session.tools.usePreset
  });
  const favorites = createFavoritePresets();
  const thumbnails = session.document.layerThumbnails;

  return {
    /** Session and LEGO-host operator dispatcher for part actions. */
    operators,
    /** The session's one property registry: the brush, color, view, symmetry, pen, brush setting and layer properties. */
    properties,
    /**
     * The pickers' own state beside the `color.value` property: the HSV and OKLCH intent they keep across black and
     * white where hex has no hue or chroma, recent colors, and wheel preferences.
     */
    color: {
      hsv,
      recent: session.tools.recentColors,
      /** The color shown at a point of the canvas, in CSS pixels; see `createCanvasColorPicker`. */
      at: session.tools.colorPicker.sampleAt,
      /** The next canvas contact picks a color. */
      picking: session.tools.colorPicker.armed,
      coolorus: session.tools.coolorus,
      oklch: {
        wheel: oklch.read,
        setIntent: oklch.setIntent,
        /** Preserves OKLCH hue/chroma intent across black/white while writing the `color.value` property. */
        edit(next: WheelColor) {
          oklch.setIntent(next);
          void dispatchPropertyWrite(operators, colorValue, wheelToHex(next), 'part');
        },
        ...session.tools.colorWheel
      }
    },
    /** Brush presets, drawn stroke previews, recent history, and user-brush management. */
    presets: {
      /** The brushes that can be chosen: the library's, less those being deleted. */
      all: (): readonly BrushPreset[] => {
        const deleting = own.deleting();
        return deleting.size ? library.presets().filter(({ id }) => !deleting.has(id)) : library.presets();
      },
      /** The library's brushes, those being deleted included, as the brush library lists them. */
      listed: library.presets,
      /** A preset's images for its sample as it draws now, the images of its edit in the studio included. */
      resources: (entry: BrushPreset) => drawnResources(library, brushTools.editedResources, entry),
      /** `preset` as it draws now, with its changes and its edit in the studio; see `asDrawn`. Reactive. */
      drawn: brushTools.asDrawn,
      /** Whether preset `id` differs from its saved state; reactive. */
      modified: brushTools.modified,
      recent: () => [preset(), ...session.tools.recentPresets.recent(7)],
      /** The brushes that paint used before the one in use, the latest first. */
      recentBrushes: () => recentBrushes(session.tools.recentPresets, library),
      /** The user's starred brushes. */
      favorites,
      /** Renaming and undoable deleting of the user's own brushes; see `createOwnBrushes`. */
      own
    },
    /** Document readiness, undo/redo availability, layer tree state, mask view, and layer thumbnails. */
    document: {
      ready: session.document.ready,
      canUndo: () => session.document.ready() && session.document.engine.state().canUndo,
      canRedo: () => session.document.ready() && session.document.engine.state().canRedo,
      state: session.document.engine.state,
      maskView: session.document.engine.maskView,
      /** Asks for layer images of `cssSize` while the returned release is not called; see `createLayerThumbnails`. */
      wantThumbnails: (cssSize?: number) => thumbnails?.want(cssSize) ?? (() => {}),
      thumbnail: (id: string) => thumbnails?.thumbnail(id)?.src,
      /** The layers painted at a point of the canvas, in CSS pixels, topmost first; see `PaintEngine.layersAt`. */
      layersAt: session.tools.layerPicker.find
    },
    /** Active tool, eraser mode, QuickShape, transform modal state, and live pen pressure probes. */
    tools: {
      current: tool,
      preset,
      /** The brush paints with the clear color, erasing with its own tip; `canClear` tells whether it can. */
      paintsClear: brushTools.paintsClear,
      canClear: brushTools.canClear,
      /** The next canvas contact picks a layer; see `createLayerPicker`. */
      pickingLayer: session.tools.layerPicker.armed,
      quickShape: createMemo(() => session.tools.quickShape.settings().enabled),
      transforming: session.canvas.transform.active,
      /** Live pen pressure telemetry beside the `pen.pressureCurve` property. */
      pen: {
        calibrated: () => !!session.host.pressureCalibration.calibration(),
        marker: session.host.penPressure.marker,
        measured: session.host.penPressure.measured
      }
    },
    /** Floating window state, grid cell size, interface appearance, and board workspace controls. */
    workspace: {
      isWindowOpen: session.host.windows.isOpen,
      cell: options.cell,
      luminance: options.luminance ?? (() => defaultLuminance),
      accent: options.accent ?? (() => defaultAccent),
      corners: options.corners ?? (() => defaultCorners),
      zen: options.zen ?? (() => false),
      penPoint: options.penPoint ?? (() => undefined),
      workspaces: options.workspaces,
      onBoard: options.onBoard,
      placePart: options.placePart,
      togglePart: options.togglePart,
      brushPanel: options.brushPanel,
      popupKept: options.popupKept,
      popupAtPen: options.popupAtPen,
      keepPopup: options.keepPopup
    }
  };
}

/**
 * The subsystems of a drawing session (`PaintSession`) the LEGO facade reads: host windows and pen telemetry, document
 * engine and thumbnails, tools/presets/color preferences, transform state, and the command/property registry.
 */
export type LegoSession = {
  host: {
    windows: Pick<PaintSession['host']['windows'], 'isOpen'>;
    pressureCalibration: Pick<PaintSession['host']['pressureCalibration'], 'calibration'>;
    penPressure: Pick<PaintSession['host']['penPressure'], 'marker' | 'measured'>;
  };
  document: Pick<PaintSession['document'], 'ready'> & {
    engine: Pick<PaintSession['document']['engine'], 'state' | 'maskView'>;
    /** Layer images for the layer parts; without it they show none. */
    layerThumbnails?: Pick<PaintSession['document']['layerThumbnails'], 'want' | 'thumbnail'>;
  };
  tools: Pick<PaintSession['tools'], 'tool' | 'usePreset' | 'recentColors' | 'coolorus' | 'colorWheel'> & {
    brushTools: Pick<
      PaintSession['tools']['brushTools'],
      'preset' | 'canClear' | 'paintsClear' | 'editedResources' | 'asDrawn' | 'modified'
    >;
    library: Pick<PaintSession['tools']['library'], 'presets' | 'resources' | 'find'>;
    quickShape: Pick<PaintSession['tools']['quickShape'], 'settings'>;
    layerPicker: Pick<PaintSession['tools']['layerPicker'], 'armed' | 'find'>;
    colorPicker: Pick<PaintSession['tools']['colorPicker'], 'armed' | 'sampleAt'>;
    recentPresets: Pick<PaintSession['tools']['recentPresets'], 'recent'>;
  };
  canvas: {
    transform: Pick<PaintSession['canvas']['transform'], 'active'>;
  };
  commands: Pick<PaintSession['commands'], 'operators' | 'properties'>;
};

/** The inferred capabilities keep their contracts tied to the session and feature factories. */
export type LegoServices = ReturnType<typeof createLegoServices>;

/** One studio scope. Only PartFrame, StudioSettingRow and definition bindings read this context. */
export const LegoServicesContext = createContext<LegoServices>();

/** Keeps picker coordinates across black/white where hex loses hue or chroma, updating when hex diverges. */
function createColorIntent<Coordinates>(
  color: () => string,
  fromHex: (hex: string, previous?: Coordinates) => Coordinates,
  toHex: (coordinates: Coordinates) => string
) {
  const [intent, setIntent] = createSignal<Coordinates>();
  const read = createMemo<Coordinates>((previous) => {
    const requested = intent();
    const hex = color();
    const kept = requested && toHex(requested) === hex ? requested : previous;
    return kept && toHex(kept) === hex ? kept : fromHex(hex, kept);
  });
  return { read, setIntent };
}
