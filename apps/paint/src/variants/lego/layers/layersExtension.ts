import type { JSX } from '@solidjs/web';
import type { Accessor } from 'solid-js';
import type { SketchIconName } from '../../../shared/ui/SketchIcon';
import type { BlendModeInfo, LayerNode } from './layersModel';

/**
 * What a host adds to `LayersStripPart` and its properties popover beyond what the drawing keeps: Paint Lab's
 * PSD-like prototype plugs in Fill, Blend If, colour tags, Reference, the other locks, Solo, the Paper row, favourite
 * blend modes, Clear and a toast Undo of its own this way. Everything here is optional; without it the strip shows only
 * the properties of the model's core. Each hook runs once per place it shows, under the strip's or popover's owner, so
 * that a host may keep state of its own in it.
 */
export type LayersStripExtension = {
  /**
   * Small marks on a tile's badge row, and after a wide row's blend mode and opacity, such as a Reference badge.
   * Called once per tile under the strip's owner; read `node` where the mark is built to follow the layer.
   */
  badges?: (node: Accessor<LayerNode>) => JSX.Element;
  /**
   * A mark in the corner of a narrow tile (`tile`) or before a wide row's name (`row`), such as a colour dot. In a
   * tile it sits above the thumbnail, so the host positions it; `shifted` is true while the tile is the active one,
   * whose top left corner the strip's own controls take.
   */
  marker?: (
    node: Accessor<LayerNode>,
    place: { kind: 'tile'; shifted: Accessor<boolean> } | { kind: 'row' }
  ) => JSX.Element;
  /**
   * Vertical sliders beside Opacity on the popover's Blending page, such as Fill, for the layer the popover follows.
   * Read `layer` where a value is shown, so that a slider keeps its focus while the layer changes.
   */
  blendingSliders?: (layer: Accessor<LayerNode>) => JSX.Element;
  /** Pages the popover's main page lists below its quick toggles, each opened by a row of its own. */
  pages?: readonly LayerPropertiesPage[];
  /** Further meanings of a tile's eye button, such as Solo on a long press. */
  eye?: LayerEyeHooks;
  /**
   * A row pinned below the layers, such as a Paper row with its popover; `view` is how the strip is shown. The host
   * keeps any popover it opens, and shows none while the strip is not `interactive`.
   */
  footer?: (view: { wide: boolean; interactive: boolean }) => JSX.Element;
  /**
   * Buttons at the right of the toast that reports a gesture, such as an Undo of the host's own; `dismiss` hides the
   * toast. The drawing leaves it out, as its Undo is the board's.
   */
  toastActions?: (dismiss: () => void) => JSX.Element;
  /** Action tiles after the popover's own, such as Clear, for the layer the popover follows; `close` closes the popover. */
  actions?: (layer: Accessor<LayerNode>, close: () => void) => JSX.Element;
  /**
   * Content above the Blending page's mode list, such as a Favorites section; `view` has the modes offered to the
   * layer, the one it has, and `choose` to give it another.
   */
  blendListHead?: (view: {
    modes: Accessor<readonly BlendModeInfo[]>;
    selected: Accessor<string>;
    choose: (id: string) => void;
  }) => JSX.Element;
  /** What the layer's mode does, drawn on the row that opens the Blending page. */
  blendPicture?: (mode: BlendModeInfo) => JSX.Element;
  /** The Blending page's modes, all with a picture, in place of its list of names; `view` as in `blendListHead`. */
  blendModes?: (view: {
    layer: Accessor<LayerNode>;
    modes: Accessor<readonly BlendModeInfo[]>;
    selected: Accessor<string>;
    choose: (id: string) => void;
  }) => JSX.Element;
  /** A control at the end of a mode's row in the Blending list, such as a favourite star. */
  blendRowEnd?: (mode: BlendModeInfo) => JSX.Element;
};

/** The hooks of a tile's eye button. A short press toggles the layer's visibility unless `tap` takes it. */
export type LayerEyeHooks = {
  /** A hold of about 420 ms on the eye of layer `id`; the press that follows it does not toggle visibility. */
  longPress: (id: string) => void;
  /** A short press on the eye of `node`: true when the host handled it, so that visibility stays as it is. */
  tap?: (node: LayerNode) => boolean;
  /** Whether `node` shows in the strip, for a host whose view differs from `node.visible`, such as a Solo; defaults to it. */
  shown?: (node: LayerNode) => boolean;
  /** Whether the eye of layer `id` carries the strip's accent mark (`data-marked`). */
  marked?: (id: string) => boolean;
};

/** A page of the layer properties popover: one row on the main page, and what it opens. */
export type LayerPropertiesPage = {
  /** Distinguishes the page from the popover's own and the host's other pages. */
  id: string;
  /** The row's label and the page's title; the row's accessible name is `Open <title>`. */
  title: string;
  icon: SketchIconName;
  /** Whether the page is offered for a layer; for every one by default. */
  offered?: (layer: LayerNode) => boolean;
  /** The row's trailing state, such as `Off` or a colour dot, for the layer the popover follows. */
  summary: (layer: Accessor<LayerNode>) => JSX.Element;
  /** The page below its header, for the layer the popover follows. */
  body: (layer: Accessor<LayerNode>) => JSX.Element;
  /** An action at the header's right, such as Reset. */
  headerAction?: { label: string; icon: SketchIconName; run: (layer: LayerNode) => void };
};
