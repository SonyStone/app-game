import type { AdjustmentKind, AdjustmentSettings } from '@app-game/paint-core/adjustments';
import type { LayerEffect } from '@app-game/paint-core/layerEffects';
import type { Accessor } from 'solid-js';
import type { SketchIconName } from '../../../shared/ui/SketchIcon';
import { blendModeCatalog } from '../../../features/layers';

/**
 * What the layers strip (`LayersStripPart`), its properties popover and the Layers button show and edit: a stack of
 * layers, top layer first, and the commands on it. The drawing and Paint Lab's PSD-like prototype both use this API.
 *
 * The core members are what every model offers. What only some models offer comes in two forms, and the UI shows a
 * control only where its model offers it, so that nothing looks operable and does nothing:
 *
 * - `capabilities` lists the layer properties the model keeps and the drop zones a drag may end in;
 * - a feature with its own state and commands (groups, masks, multi-selection) is a member that is present only when
 *   the model offers it.
 *
 * What a host adds beyond the drawing's own layers (Solo, Paper, favourite blend modes, clearing pixels, a toast Undo
 * of its own, Fill, Blend If) plugs in through a `LayersStripExtension`.
 *
 * Commands that change the document's structure (add, duplicate, delete, merge, reorder, group) wait for `ready`;
 * selecting a layer and changing its properties do not, as in the older layer parts.
 */
export type LayersModel = {
  capabilities: LayersCapabilities;
  /** Structural commands are accepted; while false the UI disables them. */
  ready: () => boolean;
  /** The layer tree, top layer first in every array. A model without groups has no `children`. */
  layers: () => readonly LayerNode[];
  activeId: () => string;
  activeLayer: () => LayerNode | undefined;
  /** Every layer and group in the tree. */
  totalCount: () => number;
  /** Makes `id` the active layer, painting on its pixels (not its mask). */
  select: (id: string) => void;
  /**
   * The editable properties of layer or folder `id`, bound to it for the life of the caller's owner: a control calls
   * it where it starts an interaction, so the edit lands on that layer even if the selection moves meanwhile. Each
   * field's `set` is one change of the model, and its `read` follows the layer live, also through a delete and an undo
   * that brings the same ID back; call this under a component's owner, not in an event handler.
   */
  properties: (id: string) => LayerProperties;
  /** Adds an empty layer and makes it active. */
  addLayer: () => void;
  /** Adds an empty layer above the active one, clipped to it and in Multiply, to shade within its silhouette. */
  addShade?: () => void;
  /** Adds a copy of `id` right above it and makes the copy active. */
  duplicate: (id: string) => void;
  /** Whether `id` may be deleted: a drawing keeps at least one layer. */
  canDelete: (id: string) => boolean;
  delete: (id: string) => void;
  /** Whether `id` has a layer below it to merge into. */
  canMergeDown: (id: string) => boolean;
  /** Merges `id` into the layer right below it, which becomes active. */
  mergeDown: (id: string) => void;
  /** Moves `dragId` to `zone` of `targetId`: above it, below it, into its group or clipped onto it. */
  reorder: (dragId: string, targetId: string, zone: ReorderZone) => void;
  /**
   * Asks for layer thumbnails about `cssSize` CSS pixels on their longer side and returns the release. Called only by
   * a mounted live view, never by a catalog preview; models whose thumbnails are always there leave it out.
   */
  wantThumbnails?: (cssSize: number) => () => void;
  /** Several layers selected at once by a swipe, and what can be done to all of them. */
  selection?: {
    ids: () => readonly string[];
    toggle: (id: string) => void;
    clear: () => void;
    delete: (ids: readonly string[]) => void;
  };
  groups?: LayerGroups;
  masks?: LayerMasks;
  adjustments?: LayerAdjustments;
  effects?: LayerEffects;
};

/**
 * The layer properties a model keeps and the drop zones a drag may end in. What a host adds beyond them, such as Fill,
 * Blend If, colour tags, Reference and further locks, it plugs into the strip as a `LayersStripExtension`.
 */
type LayersCapabilities = {
  /** The blend modes offered for layers; groups also take the `groupOnly` ones. */
  blendModes: readonly BlendModeInfo[];
  /** The lock kinds offered; the popover's quick toggle offers the transparent-pixels lock where `alpha` is listed. */
  locks: readonly string[];
  clipping: boolean;
  /** Where a dragged tile may land: above (`before`) or below (`after`) another, into a group, clipped onto a layer. */
  dropZones: readonly ReorderZone[];
};

/** Folders of layers: drill-in in the narrow strip, an expandable tree in the wide one. */
type LayerGroups = {
  /**
   * Folders blend but have nothing else a layer has: a blend mode, Pass Through too, and an opacity, and they can be
   * the clipping base of the layers right above them (a clip drop onto a folder), but they have no locks, mask or
   * clipping of their own and cannot merge. The properties popover then offers a folder its blending and visibility in
   * place of the layer toggles, and Ungroup in place of Merge. Otherwise the folder offers the same properties as a layer.
   */
  blendOnly?: boolean;
  /** The groups the narrow strip has entered, outermost first. */
  stack: () => readonly string[];
  /** The groups open in the wide tree. */
  expandedIds: () => readonly string[];
  /** Adds an empty group above the active layer. */
  add: () => void;
  enter: (id: string) => void;
  exit: () => void;
  toggleExpand: (id: string) => void;
  /** Puts `ids` into a new group at the topmost one's place. */
  group: (ids: readonly string[]) => void;
  /** Moves `id` out of its group to right above the group. */
  moveOut: (id: string) => void;
  /** Puts the contents of group `id` in its place, in their order, and removes the group. */
  ungroup?: (id: string) => void;
};

/** Adjustment layers, which recolor what is below them, and their settings. */
type LayerAdjustments = {
  /** Adds an adjustment that changes nothing yet right above `id`, clipped to it, and makes it active. */
  add: (id: string, kind: AdjustmentKind) => void;
  /** Shows adjustment `id` with other settings until the drawing changes, or its own again without them. */
  preview: (id: string, settings: AdjustmentSettings | undefined) => void;
  /** Gives adjustment `id` its settings as one change. */
  set: (id: string, settings: AdjustmentSettings) => void;
};

/** The effects of layers and folders, such as shadows and outlines, which follow their shape. */
type LayerEffects = {
  /** Shows `id` with other effects until the drawing changes, or its own again without them. */
  preview: (id: string, effects: LayerEffect[] | undefined) => void;
  /** Gives `id` its effects as one change. */
  set: (id: string, effects: LayerEffect[]) => void;
  /** The color new effects take: the brush's. */
  color: () => LayerEffect['color'];
};

/** Layer masks and painting on them, with the red overlay that shows a mask on the canvas. */
type LayerMasks = {
  /** Whether the brush paints the active layer's pixels or its mask. */
  target: () => 'layer' | 'mask';
  /** The red overlay is shown while painting a mask. */
  overlay: () => boolean;
  /** Whether painting on the mask reveals (white) or hides (black). */
  brush: () => 'reveal' | 'hide';
  /** Makes `id` active and paints on its pixels or its mask. */
  setTarget: (id: string, target: 'layer' | 'mask') => void;
  /** Leaves the mask and paints on the active layer's pixels again. */
  exit: () => void;
  add: (id: string) => void;
  toggleEnabled: (id: string) => void;
  invert: (id: string) => void;
  remove: (id: string) => void;
  toggleOverlay: () => void;
  setBrush: (brush: 'reveal' | 'hide') => void;
  /** Links the mask of `id` to its pixels, so they move together, or unlinks it; present when the model keeps links. */
  toggleLinked?: (id: string) => void;
  /**
   * Multiplies the mask of `id` into its pixels and removes it, as one undo step; present when the model can, and
   * offered for the layers `canApply` accepts.
   */
  apply?: (id: string) => void;
  canApply?: (id: string) => boolean;
};

/**
 * One node of the layer tree as the layers UI shows it. Properties a model does not keep may be omitted. A host that
 * keeps more, such as Fill or colour tags, gives its nodes the fields and reads them in its `LayersStripExtension`.
 */
export type LayerNode = {
  id: string;
  name: string;
  type: 'raster' | 'group';
  visible: boolean;
  /** The ID of one of the model's `capabilities.blendModes`. */
  blend: string;
  /** Opacity in percent, `0..100`. */
  opacity: number;
  clipping: boolean;
  /** Active locks by kind (`capabilities.locks`); omitted or partial when a model supports only a subset of locks. */
  locks?: Readonly<Record<string, boolean | undefined>>;
  /** The layer's picture as an image URL; undefined while there is none, as before the engine has made one. */
  thumb: string | undefined;
  /** Shown while there is no `thumb`, for a layer that has no picture of its own; a sheet of paper by default. */
  icon?: SketchIconName;
  /** The layer is an adjustment, without pixels; `settings` when they can be edited. */
  adjustment?: { settings?: AdjustmentSettings };
  mask?: LayerMask;
  /** The effects it has, bottom first, those switched off included. */
  effects?: readonly LayerEffect[];
  children?: readonly LayerNode[];
};

/**
 * One layer property as the layers UI reads and edits it. `set` commits the value and does nothing for one that
 * changes nothing or that the layer cannot take.
 */
export type LayerField<Value> = {
  read: Accessor<Value>;
  set: (value: Value) => void;
};

/** The properties every layers model lets the UI edit: what a drawing's layer and folder keep. */
export type LayerProperties = {
  /** Committed as given, trimmed; an empty name changes nothing. */
  name: LayerField<string>;
  visible: LayerField<boolean>;
  /** In percent, `0..100`, as `LayerNode.opacity`. */
  opacity: LayerField<number>;
  /** Fill in percent, `0..100`; present when the model keeps it. */
  fill?: LayerField<number>;
  blend: LayerField<string>;
  /** The lock on transparent pixels. */
  alphaLock: LayerField<boolean>;
  clipping: LayerField<boolean>;
};

/** Where a dragged tile lands relative to the tile under it. */
export type ReorderZone = 'before' | 'after' | 'into' | 'clip';

/** One blend mode a model offers: display label, compact strip badge, and the group its list section is titled by. */
export type BlendModeInfo = {
  id: string;
  label: string;
  short: string;
  group: string;
  /** Offered first; a model that marks some modes so has the rest behind a button. */
  common?: true;
  /** Offered to folders only, as Pass Through is. */
  groupOnly?: true;
};

/** The blend modes of the drawing's engine: Pass Through for folders, and those raster layers take too. */
export const layerBlendModes: readonly BlendModeInfo[] = [
  { id: 'pass-through', label: 'Pass Through', short: 'PT', group: 'Normal', common: true, groupOnly: true },
  ...blendModeCatalog
];

/** Looks up display info for blend mode `id` among a model's `modes`; an ID they lack shows as itself. */
export function blendModeInfo(modes: readonly BlendModeInfo[], id: string): BlendModeInfo {
  return modes.find((entry) => entry.id === id) ?? { id, label: id, short: id, group: '' };
}

/** The titles of the groups `modes` fall in, in the order they first appear. */
export function blendModeGroups(modes: readonly BlendModeInfo[]): string[] {
  return [...new Set(modes.map((mode) => mode.group))];
}

type LayerMask = {
  /** The mask's picture as an image URL; undefined while there is none, as before the engine has made one. */
  thumb: string | undefined;
  enabled: boolean;
  linked: boolean;
  inverted: boolean;
};

/** Finds node `id` anywhere in the layer tree. */
export function findNode(nodes: readonly LayerNode[], id: string): LayerNode | undefined {
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }

    if (node.children) {
      const found = findNode(node.children, id);
      if (found) {
        return found;
      }
    }
  }

  return undefined;
}

/** Flattens the visible tree for the wide indented view, respecting `expandedIds`. */
export function flattenVisibleTree(
  nodes: readonly LayerNode[],
  expandedIds: readonly string[],
  depth = 0,
  parentId?: string
): { node: LayerNode; depth: number; parentId: string | undefined }[] {
  const expanded = new Set(expandedIds);
  const rows: { node: LayerNode; depth: number; parentId: string | undefined }[] = [];
  for (const node of nodes) {
    rows.push({ node, depth, parentId });
    if (node.type === 'group' && node.children && expanded.has(node.id)) {
      rows.push(...flattenVisibleTree(node.children, expandedIds, depth + 1, node.id));
    }
  }

  return rows;
}

/** Resolves the current folder's children and group breadcrumb for the narrow strip view. */
export function nodesAtGroupStack(nodes: readonly LayerNode[], stack: readonly string[]) {
  let items = nodes;
  const breadcrumb: LayerNode[] = [];
  for (const groupId of stack) {
    const found = items.find((node) => node.id === groupId && node.type === 'group');
    if (!found) {
      break;
    }

    breadcrumb.push(found);
    items = found.children ?? [];
  }

  return { items, currentGroup: breadcrumb.at(-1), breadcrumb };
}
