import type { JSX } from '@solidjs/web';
import type { Accessor } from 'solid-js';
import type { SketchIconName } from '../../../shared/ui/SketchIcon';
import type { LayerNode } from './layersModel';

/**
 * What a host adds to `LayersStripPart` and its properties popover beyond what the drawing keeps: Paint Lab's
 * PSD-like prototype plugs in Fill, Blend If, colour tags, Reference and the other locks this way. Everything here is
 * optional; without it the strip shows only the properties of the model's core.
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
};

/** A page of the layer properties popover: one row on the main page, and what it opens. */
export type LayerPropertiesPage = {
  /** Distinguishes the page from the popover's own and the host's other pages. */
  id: string;
  /** The row's label and the page's title; the row's accessible name is `Open <title>`. */
  title: string;
  icon: SketchIconName;
  /** The row's trailing state, such as `Off` or a colour dot, for the layer the popover follows. */
  summary: (layer: Accessor<LayerNode>) => JSX.Element;
  /** The page below its header, for the layer the popover follows. */
  body: (layer: Accessor<LayerNode>) => JSX.Element;
  /** An action at the header's right, such as Reset. */
  headerAction?: { label: string; run: (layer: LayerNode) => void };
};
