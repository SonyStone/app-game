import { dispatchPropertyWrite } from '../../../features/operators';
import { path } from '../../../features/properties';
import { GpuFace } from '../GpuFace';
import { createMemo, merge } from 'solid-js';
import {
  autoWheelLook,
  HarmonyPart,
  HexPart,
  HistoryPart,
  MaskPart,
  PairPart,
  ClearPart,
  PalettePart,
  RecentColorPart,
  SwatchPart,
  wheelLooks,
  WheelPart
} from '../colorParts';
import type { LegoServices } from '../LegoServices';
import { swatchPanelParts } from '../swatchPanelParts';
import { definePart, type PartBinding } from './definition';

/**
 * The colors painted with before the one in use, the latest first: a painting goes back and forth between a few, and
 * each is a press away here without the picker.
 */
const recentColorParts = [1, 2].map((place) =>
  definePart({
    kind: `color:recent-${place}`,
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: place === 1 ? 'Last color' : 'Color before last',
    defaultSpan: { columns: 1, rows: 1 },
    endsMenu: true,
    needs: (s, f) => {
      const current = s.properties.bind(path.color.value);
      return {
        label: place === 1 ? 'Last color' : 'Color before last',
        hint: place === 1 ? ' · Shift X' : '',
        get color() {
          return s.color.recent.last(current.read(), place)[place - 1];
        },
        onPress: f.command(() => s.operators.dispatch('color.back', { by: place }, { source: 'part' }))
      };
    },
    View: RecentColorPart
  })
);

/** Static color definitions. The views receive controlled colors/settings and guarded commands only. */
export const colorParts = [
  ...recentColorParts,
  definePart({
    kind: 'color:swatch',
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: 'Swatch',
    defaultSpan: { columns: 2, rows: 2 },
    owned: { parts: swatchPanelParts },
    needs: (s, f) => {
      const color = s.properties.bind(path.color.value);
      return {
        get color() {
          return color.read();
        },
        get clear() {
          return s.tools.paintsClear();
        },
        get span() {
          return f.span;
        },
        get open() {
          return f.open;
        },
        onOpen: f.onOpen
      };
    },
    View: SwatchPart
  }),
  definePart({
    kind: 'view:overview',
    family: 'action',
    group: 'view',
    section: 'Tools',
    label: 'View overview',
    defaultSpan: { columns: 4, rows: 2 },
    needs: () => ({}),
    View: () => <span role="img" aria-label="Drawing viewport overview" style={{ position: 'relative', display: 'grid', width: '100%', height: '100%', 'place-items': 'center' }}>
      View overview<GpuFace recipe="studio.overview" />
    </span>
  }),
  definePart({
    kind: 'color:wheel',
    family: 'color',
    group: 'color-pickers',
    section: 'Color',
    label: 'Picker',
    takesPoint: true,
    defaultSpan: { columns: 5, rows: 5 },
    looks: { looks: wheelLooks, auto: autoWheelLook },
    needs: (s, f) =>
      merge(colorInput(s, f), {
        get span() {
          return f.span;
        },
        get look() {
          return f.look;
        },
        oklch: {
          wheel: s.color.oklch.wheel,
          settings: s.color.oklch.settings,
          edit: f.command(s.color.oklch.edit),
          settle: f.command(() =>
            s.operators.dispatch('color.remember', { color: s.properties.bind(path.color.value).read() }, { source: 'part' })
          ),
          update: f.command(s.color.oklch.update)
        },
        coolorus: { settings: s.color.coolorus.settings, update: f.command(s.color.coolorus.update) }
      }),
    View: WheelPart
  }),
  definePart({
    kind: 'color:pair',
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: 'Fore/back',
    defaultSpan: { columns: 2, rows: 1 },
    needs: (s, f) => {
      const foreground = s.properties.bind(path.color.value);
      const background = s.properties.bind(path.color.background);
      const colors = createMemo(() => ({
        foreground: foreground.read(),
        background: background.read()
      }));
      return {
        get colors() {
          return colors();
        },
        get clear() {
          return s.tools.paintsClear();
        },
        get span() {
          return f.span;
        },
        swap: f.command(() => s.operators.dispatch('color.swap', undefined, { source: 'part' }))
      };
    },
    View: PairPart
  }),
  definePart({
    kind: 'color:clear',
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: 'Clear color',
    endsMenu: true,
    lends: true,
    defaultSpan: { columns: 1, rows: 1 },
    needs: (s, f) => ({
      get on() {
        return s.tools.paintsClear();
      },
      get disabled() {
        return !s.tools.canClear();
      },
      toggle: f.command(() => s.operators.dispatch('color.setClear', undefined, { source: 'part' }))
    }),
    View: ClearPart
  }),
  definePart({
    kind: 'color:hex',
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: 'Hex',
    defaultSpan: { columns: 3, rows: 1 },
    needs: (s, f) =>
      merge(colorInput(s, f), {
        get span() {
          return f.span;
        }
      }),
    View: HexPart
  }),
  definePart({
    kind: 'color:history',
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: 'History',
    defaultSpan: { columns: 4, rows: 1 },
    needs: (s, f) =>
      merge(colorInput(s, f), {
        get span() {
          return f.span;
        },
        get colors() {
          return s.color.recent.colors();
        }
      }),
    View: HistoryPart
  }),
  definePart({
    kind: 'color:palette',
    family: 'color',
    group: 'colors',
    section: 'Color',
    label: 'Palette',
    defaultSpan: { columns: 4, rows: 2 },
    needs: (s, f) =>
      merge(colorInput(s, f), {
        get span() {
          return f.span;
        }
      }),
    View: PalettePart
  }),
  definePart({
    kind: 'color:harmony',
    family: 'color',
    group: 'color-pickers',
    section: 'Color',
    label: 'Harmony',
    defaultSpan: { columns: 4, rows: 1 },
    needs: guides,
    View: HarmonyPart
  }),
  definePart({
    kind: 'color:mask',
    family: 'color',
    group: 'color-pickers',
    section: 'Color',
    label: 'Gamut mask',
    defaultSpan: { columns: 4, rows: 1 },
    needs: guides,
    View: MaskPart
  })
];

function colorInput(s: LegoServices, f: PartBinding) {
  const foreground = s.properties.bind(path.color.value);
  return {
    get color() {
      return foreground.read();
    },
    onInput: f.command((color: string) => dispatchPropertyWrite(s.operators, foreground, color, 'part')),
    onCommit: f.command((color: string) => s.operators.dispatch('color.remember', { color }, { source: 'part' }))
  };
}

function guides(s: LegoServices, f: PartBinding) {
  return {
    get span() {
      return f.span;
    },
    get settings() {
      return s.color.oklch.settings();
    },
    onSettings: f.command(s.color.oklch.update)
  };
}
