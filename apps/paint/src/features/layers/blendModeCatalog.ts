import type { BlendMode } from '@app-game/paint-core/blendModes';

/** One blend mode as menus show it. */
export type BlendModeEntry = {
  id: BlendMode;
  label: string;
  /** A badge of two or three letters for a layer tile. */
  short: string;
  /** What the mode does, by which menus group it. */
  group: 'Normal' | 'Darken' | 'Lighten' | 'Contrast' | 'Compare' | 'Color';
  /** One of the few modes a painter reaches for, which menus offer before the rest. */
  common?: true;
  /** A sentence for tooltips. */
  description: string;
};

/** A folder's own mode, in which it shows its layers as they are; menus offer it before the rest. */
export const passThroughMode = {
  id: 'pass-through',
  label: 'Pass Through',
  short: 'PT',
  group: 'Normal',
  common: true,
  description: 'Pass Through: the folder shows its layers as they are'
} as const;

/** Every blend mode in Photoshop's menu order. */
export const blendModeCatalog: readonly BlendModeEntry[] = [
  {
    id: 'normal',
    label: 'Normal',
    short: 'N',
    group: 'Normal',
    common: true,
    description: 'Normal: the classic blend of encoded colors'
  },
  {
    id: 'dissolve',
    label: 'Dissolve',
    short: 'Ds',
    group: 'Normal',
    description: 'Dissolve: turns transparency into grain'
  },
  {
    id: 'darken',
    label: 'Darken',
    short: 'Dk',
    group: 'Darken',
    description: 'Darken: keeps the darker value of each channel'
  },
  {
    id: 'multiply',
    label: 'Multiply',
    short: 'M',
    group: 'Darken',
    common: true,
    description: 'Multiply: darkens, like layered transparent ink'
  },
  {
    id: 'color-burn',
    label: 'Color Burn',
    short: 'CB',
    group: 'Darken',
    description: 'Color Burn: darkens and saturates'
  },
  {
    id: 'linear-burn',
    label: 'Linear Burn',
    short: 'LB',
    group: 'Darken',
    description: 'Linear Burn: darkens evenly, deeper than Multiply'
  },
  {
    id: 'darker-color',
    label: 'Darker Color',
    short: 'DC',
    group: 'Darken',
    description: 'Darker Color: keeps the darker of the two colors'
  },
  {
    id: 'lighten',
    label: 'Lighten',
    short: 'Lt',
    group: 'Lighten',
    description: 'Lighten: keeps the lighter value of each channel'
  },
  {
    id: 'screen',
    label: 'Screen',
    short: 'Sc',
    group: 'Lighten',
    common: true,
    description: 'Screen: lightens, like projected light'
  },
  {
    id: 'color-dodge',
    label: 'Color Dodge',
    short: 'CD',
    group: 'Lighten',
    common: true,
    description: 'Color Dodge: burns highlights in, for glows and sparks'
  },
  {
    id: 'linear-dodge',
    label: 'Linear Dodge (Add)',
    short: 'Add',
    group: 'Lighten',
    common: true,
    description: 'Linear Dodge: adds light to light'
  },
  {
    id: 'lighter-color',
    label: 'Lighter Color',
    short: 'LC',
    group: 'Lighten',
    description: 'Lighter Color: keeps the lighter of the two colors'
  },
  {
    id: 'overlay',
    label: 'Overlay',
    short: 'Ov',
    group: 'Contrast',
    common: true,
    description: 'Overlay: raises contrast, darkening darks and lightening lights'
  },
  {
    id: 'soft-light',
    label: 'Soft Light',
    short: 'SL',
    group: 'Contrast',
    common: true,
    description: 'Soft Light: a gentle Overlay'
  },
  {
    id: 'hard-light',
    label: 'Hard Light',
    short: 'HL',
    group: 'Contrast',
    description: 'Hard Light: Overlay led by the upper layer'
  },
  {
    id: 'vivid-light',
    label: 'Vivid Light',
    short: 'VL',
    group: 'Contrast',
    description: 'Vivid Light: Color Burn in darks, Color Dodge in lights'
  },
  {
    id: 'linear-light',
    label: 'Linear Light',
    short: 'LL',
    group: 'Contrast',
    description: 'Linear Light: Linear Burn in darks, Linear Dodge in lights'
  },
  {
    id: 'pin-light',
    label: 'Pin Light',
    short: 'PL',
    group: 'Contrast',
    description: 'Pin Light: replaces only much darker and much lighter colors'
  },
  {
    id: 'hard-mix',
    label: 'Hard Mix',
    short: 'HM',
    group: 'Contrast',
    description: 'Hard Mix: pushes every channel to its end'
  },
  {
    id: 'difference',
    label: 'Difference',
    short: 'Df',
    group: 'Compare',
    description: 'Difference: shows how far apart the colors are'
  },
  { id: 'exclusion', label: 'Exclusion', short: 'Ex', group: 'Compare', description: 'Exclusion: a softer Difference' },
  {
    id: 'subtract',
    label: 'Subtract',
    short: 'Sb',
    group: 'Compare',
    description: 'Subtract: takes the upper color away'
  },
  {
    id: 'divide',
    label: 'Divide',
    short: 'Dv',
    group: 'Compare',
    description: 'Divide: removes the upper color as a cast'
  },
  { id: 'hue', label: 'Hue', short: 'Hu', group: 'Color', description: 'Hue: takes only the hue of the upper layer' },
  {
    id: 'saturation',
    label: 'Saturation',
    short: 'Sa',
    group: 'Color',
    description: 'Saturation: takes only the saturation of the upper layer'
  },
  {
    id: 'color',
    label: 'Color',
    short: 'Co',
    group: 'Color',
    common: true,
    description: 'Color: tints, keeping the light and dark below'
  },
  {
    id: 'luminosity',
    label: 'Luminosity',
    short: 'Lu',
    group: 'Color',
    description: 'Luminosity: takes only the light and dark of the upper layer'
  }
];
