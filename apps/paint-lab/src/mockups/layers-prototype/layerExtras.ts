import type { BlendIfRange, LayerColorTag, LayerLockKind, LayerNode } from '@app-game/paint/lego/layers-strip';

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
export function defaultBlendIf(): NonNullable<LayerNode['blendIf']> {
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
