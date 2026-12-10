import { findNode, type BlendModeInfo, type LayerNode } from '@app-game/paint/lego/layers-strip';

/** The colour tags a prototype layer may carry, with the swatch each shows. */
export const layerColorTags: readonly { id: LayerColorTag; label: string; hex: string | undefined }[] = [
  { id: 'none', label: 'None', hex: undefined },
  { id: 'red', label: 'Red', hex: '#ef5350' },
  { id: 'orange', label: 'Orange', hex: '#ff9800' },
  { id: 'yellow', label: 'Yellow', hex: '#f2c94c' },
  { id: 'green', label: 'Green', hex: '#4caf7d' },
  { id: 'blue', label: 'Blue', hex: '#3d7eff' },
  { id: 'purple', label: 'Purple', hex: '#a864fd' },
  { id: 'gray', label: 'Gray', hex: '#8e939e' }
];

/** Returns the swatch hex for `tag`, or `undefined` when omitted or `'none'`. */
export function layerColorHex(tag: LayerColorTag | undefined) {
  return tag ? layerColorTags.find((entry) => entry.id === tag)?.hex : undefined;
}

/** Default Blend If ranges: full 0..255 with unsplit paired handles. */
export function defaultBlendIf(): NonNullable<PrototypeFields['blendIf']> {
  return {
    thisLayer: [0, 0, 255, 255],
    underlying: [0, 0, 255, 255]
  };
}

/** Whether `range` is the default full 0..255 with unsplit handles. */
export function isDefaultBlendIfRange(range: BlendIfRange) {
  return range[0] === 0 && range[1] === 0 && range[2] === 255 && range[3] === 255;
}

/** The PSD locks the Locks page offers beyond the drawing's alpha lock, in PSD order. */
export const lockToggles: readonly { kind: LayerLockKind; label: string }[] = [
  { kind: 'alpha', label: 'Alpha Lock' },
  { kind: 'pixels', label: 'Lock Pixels' },
  { kind: 'position', label: 'Lock Position' },
  { kind: 'all', label: 'Lock All' }
];

/** All 27 Photoshop-compatible PSD blend modes plus Pass Through for groups: the prototype's, not the drawing's. */
export type PsdBlendMode =
  | 'pass-through'
  | 'normal'
  | 'dissolve'
  | 'darken'
  | 'multiply'
  | 'color-burn'
  | 'linear-burn'
  | 'darker-color'
  | 'lighten'
  | 'screen'
  | 'color-dodge'
  | 'linear-dodge'
  | 'lighter-color'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'vivid-light'
  | 'linear-light'
  | 'pin-light'
  | 'hard-mix'
  | 'difference'
  | 'exclusion'
  | 'subtract'
  | 'divide'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

/** Whether `mode` is one of the PSD blend modes. */
export function isPsdBlendMode(mode: string): mode is PsdBlendMode {
  return psdBlendModes.some((entry) => entry.id === mode);
}

/** Ordered catalog of PSD blend modes (Pass Through + 27 layer modes). */
export const psdBlendModes: readonly BlendModeInfo[] = [
  { id: 'pass-through', label: 'Pass Through', short: 'PT', group: 'Normal', groupOnly: true },
  { id: 'normal', label: 'Normal', short: 'N', group: 'Normal' },
  { id: 'dissolve', label: 'Dissolve', short: 'Dis', group: 'Normal' },
  { id: 'darken', label: 'Darken', short: 'Dk', group: 'Darken' },
  { id: 'multiply', label: 'Multiply', short: 'M', group: 'Darken' },
  { id: 'color-burn', label: 'Color Burn', short: 'CB', group: 'Darken' },
  { id: 'linear-burn', label: 'Linear Burn', short: 'LB', group: 'Darken' },
  { id: 'darker-color', label: 'Darker Color', short: 'DC', group: 'Darken' },
  { id: 'lighten', label: 'Lighten', short: 'Lt', group: 'Lighten' },
  { id: 'screen', label: 'Screen', short: 'Sc', group: 'Lighten' },
  { id: 'color-dodge', label: 'Color Dodge', short: 'CD', group: 'Lighten' },
  { id: 'linear-dodge', label: 'Linear Dodge (Add)', short: 'Add', group: 'Lighten' },
  { id: 'lighter-color', label: 'Lighter Color', short: 'LC', group: 'Lighten' },
  { id: 'overlay', label: 'Overlay', short: 'Ov', group: 'Contrast' },
  { id: 'soft-light', label: 'Soft Light', short: 'SL', group: 'Contrast' },
  { id: 'hard-light', label: 'Hard Light', short: 'HL', group: 'Contrast' },
  { id: 'vivid-light', label: 'Vivid Light', short: 'VL', group: 'Contrast' },
  { id: 'linear-light', label: 'Linear Light', short: 'LL', group: 'Contrast' },
  { id: 'pin-light', label: 'Pin Light', short: 'PL', group: 'Contrast' },
  { id: 'hard-mix', label: 'Hard Mix', short: 'HM', group: 'Contrast' },
  { id: 'difference', label: 'Difference', short: 'Df', group: 'Inversion' },
  { id: 'exclusion', label: 'Exclusion', short: 'Ex', group: 'Inversion' },
  { id: 'subtract', label: 'Subtract', short: 'Sb', group: 'Inversion' },
  { id: 'divide', label: 'Divide', short: 'Dv', group: 'Inversion' },
  { id: 'hue', label: 'Hue', short: 'H', group: 'Component' },
  { id: 'saturation', label: 'Saturation', short: 'S', group: 'Component' },
  { id: 'color', label: 'Color', short: 'C', group: 'Component' },
  { id: 'luminosity', label: 'Luminosity', short: 'L', group: 'Component' }
];

/** Optional color label on a layer tile. */
export type LayerColorTag = 'none' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'gray';

/** Paper layer state pinned at the bottom of the stack. */
export type PaperState = {
  visible: boolean;
  color: string;
  label: string;
};

export const paperPresets: readonly { label: string; color: string }[] = [
  { label: 'Cream', color: '#f7f3eb' },
  { label: 'White', color: '#ffffff' },
  { label: 'Warm gray', color: '#e5e2dc' },
  { label: 'Dark', color: '#26282e' }
];

/** Four-number PSD Blend If channel tuple: `[blackLow, blackHigh, whiteLow, whiteHigh]` in `0..255`. */
export type BlendIfRange = [number, number, number, number];

/** The PSD locks: transparent pixels, all pixels, position, everything. */
export type LayerLocks = {
  alpha: boolean;
  pixels: boolean;
  position: boolean;
  all: boolean;
};

export type LayerLockKind = keyof LayerLocks;

/** What the prototype's layers keep beyond the drawing's: Fill, Reference, a colour tag, Blend If and every lock. */
export type PrototypeFields = {
  fill?: number;
  reference?: boolean;
  colorTag?: LayerColorTag;
  blendIf?: { thisLayer: BlendIfRange; underlying: BlendIfRange };
  locks?: Partial<LayerLocks>;
};

/**
 * A node of the strip as the prototype's own layers have it. The strip hands its extension plain `LayerNode`s, which in
 * the prototype are always its own nodes, so reading the extra fields is a narrowing, not a conversion.
 */
export type PrototypeNode = LayerNode & PrototypeFields;

/** Reads `node` as one of the prototype's own. */
export function prototypeNode(node: LayerNode): PrototypeNode {
  return node as PrototypeNode;
}

/** Finds node `id` anywhere in the layer tree, as one of the prototype's own. */
export function findPrototypeNode(nodes: readonly LayerNode[], id: string): PrototypeNode | undefined {
  const node = findNode(nodes, id);
  return node && prototypeNode(node);
}

/** Whether `node` is shown, taking the Solo layer into account: the soloed layer, its ancestors and its descendants are. */
export function isEffectivelyVisible(nodes: readonly LayerNode[], node: LayerNode, soloId: string | undefined) {
  if (!soloId) {
    return node.visible;
  }

  if (node.id === soloId) {
    return true;
  }

  // Keep ancestors and descendants of the soloed node visible so the soloed group/layer reads clearly.
  const soloNode = findNode(nodes, soloId);
  if (soloNode && findNode([soloNode], node.id)) {
    return true;
  }

  if (node.children && findNode(node.children, soloId)) {
    return true;
  }

  return false;
}
