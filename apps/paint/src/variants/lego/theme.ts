import type { JSX } from '@solidjs/web';
import type { LegoAccent } from './options';

/** Resolved surface palette and CSS custom properties for one LEGO UI luminance and accent pair. */
export type LegoTheme = {
  /** Whether the active plate luminance uses dark ink on light surfaces (`luminance >= 46`). */
  readonly isLight: boolean;
  /** Whether the plate is in the OLED true-black zone (`luminance <= 4`), inverting wells and modals upward. */
  readonly isOled: boolean;
  /** Opaque panel plate color in `#rrggbb` hex (true `#000000` at luminance 0). */
  readonly plate: string;
  /** Control button pad background (`#131418` on OLED so controls stand out on `#000000`, `transparent` elsewhere). */
  readonly controlBg: string;
  /** Opaque recessed well color in `#rrggbb` hex (inverted upward in the OLED zone). */
  readonly well: string;
  /** Opaque floating modal and popover surface color in `#rrggbb` hex. */
  readonly modal: string;
  /** Materialized tile fill in Edit Mode (`+6%`–`+10%` lift from plate). */
  readonly editTile: string;
  /** Control tile surface used inside modals, Brush Studio rows, and catalog previews. */
  readonly tile: string;
  /** Primary foreground ink on plates, tiles, and modals. */
  readonly ink: string;
  /** Solid accent color for active sliders, switches, focus rings, and primary buttons. */
  readonly accent: string;
  /** Foreground ink over solid `accent`. */
  readonly accentOn: string;
  /** Accented foreground ink over soft accent fills. */
  readonly accentInk: string;
  /** Pre-blended `#rrggbb` active preset background for the stroke preview renderer. */
  readonly presetActive: string;
  /** Complete set of CSS custom properties applied to the `.editor` root. */
  readonly vars: JSX.CSSProperties;
};

/**
 * Derives every Quiet UI surface, ink, accent, cutout, and hosted-component CSS token from a continuous UI
 * `luminance` (`0..92`) and `accent`.
 *
 * - At `luminance = 0` (`Black`), `--lego-plate` is exact `#000000` (OLED pixels off).
 * - In the OLED zone (`luminance <= 4`), recessed wells (`--lego-well`), modals (`--lego-modal`), and Edit Mode tiles
 *   (`--lego-edit-tile`) invert upward into `#121216`–`#18191f` because nothing can go darker than `#000000`.
 * - Foreground and accent inks switch polarity at `luminance >= 46` (the perceptual WCAG midpoint) and adapt contrast
 *   smoothly through mid-gray.
 */
export function resolveLegoTheme(luminance: number, accentId: LegoAccent): LegoTheme {
  const L = clamp(Math.round(luminance), 0, 100);
  const isOled = L <= 4;
  const isLight = L >= 46;
  const isMidDark = !isLight && L >= 28;
  const isMidLight = isLight && L < 78;

  // Ultra-subtle cool cast only in dark graphite, zero at OLED black (true #000000) and mid-gray (color-true).
  const plateCool = L <= 0 ? 0 : L < 30 ? Math.sin((L / 30) * Math.PI) * 3.5 : 0;
  const plateRgb = neutralRgb(L, plateCool);

  // On OLED true-black plates, give interactive buttons a quiet charcoal pad (~7.5% L) so hit targets do not float in
  // empty pitch black while unused panel voids remain #000000. On non-OLED plates, buttons stay transparent.
  const controlPadRgb = neutralRgb(7.5 + L * 0.5, 4);
  const controlBg = isOled ? toHex(controlPadRgb) : 'transparent';

  const wellRgb = isOled
    ? neutralRgb(11 + L * 0.5, 4.5)
    : !isLight
      ? neutralRgb(Math.max(2, L - 5), plateCool * 0.8)
      : neutralRgb(Math.max(40, L - 6), 1.5);

  const modalRgb = isOled
    ? neutralRgb(8.5 + L * 0.5, 4.5)
    : !isLight
      ? neutralRgb(L + 3.5, plateCool + 1.5)
      : neutralRgb(Math.min(97, L + 3.5), 1);

  const editTileRgb = isOled
    ? neutralRgb(10 + L * 0.65, 4.5)
    : !isLight
      ? neutralRgb(L + (isMidDark ? 7 : 8), plateCool + 2)
      : neutralRgb(Math.min(99, L + 8), 1);

  const tileRgb = isOled
    ? neutralRgb(14 + L * 0.6, 5)
    : !isLight
      ? neutralRgb(L + (isMidDark ? 7 : 8), plateCool + 2)
      : neutralRgb(Math.min(99, L + 9.5), 1);

  const trackRgb = isOled
    ? neutralRgb(11 + L * 0.5, 4.5)
    : !isLight
      ? neutralRgb(Math.max(2, L - 5.5), plateCool * 0.7)
      : neutralRgb(Math.max(40, L - 6.5), 1.5);

  // Translucent backdrop scrim so Parts & Options gently dims the canvas instead of blanking the screen solid black.
  const dialogGround = !isLight ? 'rgb(0 0 0 / 0.52)' : 'rgb(0 0 0 / 0.28)';

  const plate = toHex(plateRgb);
  const well = toHex(wellRgb);
  const modal = toHex(modalRgb);
  const editTile = toHex(editTileRgb);
  const tile = toHex(tileRgb);
  const track = toHex(trackRgb);

  const ink = !isLight
    ? isMidDark
      ? '#ffffff'
      : '#eceef2'
    : L < 54
      ? '#000000'
      : isMidLight
        ? '#101114'
        : '#1c1d22';
  const quiet = !isLight
    ? isMidDark
      ? 'rgb(255 255 255 / 0.74)'
      : 'rgb(236 238 242 / 0.62)'
    : isMidLight
      ? 'rgb(10 11 13 / 0.74)'
      : 'rgb(28 29 34 / 0.62)';

  const hover = isOled
    ? 'rgb(255 255 255 / 0.14)'
    : !isLight
      ? 'rgb(255 255 255 / 0.08)'
      : 'rgb(0 0 0 / 0.06)';
  const pressed = !isLight ? 'rgb(255 255 255 / 0.15)' : 'rgb(0 0 0 / 0.11)';
  const divider = !isLight
    ? isMidDark
      ? 'rgb(255 255 255 / 0.15)'
      : 'rgb(255 255 255 / 0.10)'
    : 'rgb(0 0 0 / 0.10)';
  const plateLine = !isLight ? 'rgb(255 255 255 / 0.24)' : 'rgb(0 0 0 / 0.24)';
  const plateRaise = !isLight
    ? isMidDark
      ? 'rgb(255 255 255 / 0.14)'
      : 'rgb(255 255 255 / 0.10)'
    : 'rgb(0 0 0 / 0.08)';
  const stud = isOled
    ? 'rgb(255 255 255 / 0.15)'
    : !isLight
      ? 'rgb(255 255 255 / 0.18)'
      : 'rgb(0 0 0 / 0.12)';
  const studRim = isOled
    ? 'rgb(255 255 255 / 0.04)'
    : !isLight
      ? 'rgb(255 255 255 / 0.06)'
      : 'rgb(0 0 0 / 0.04)';

  const shadow = isOled
    ? '0 0 0 1px rgb(255 255 255 / 0.09), 0 4px 16px rgb(0 0 0 / 0.72), 0 12px 32px rgb(0 0 0 / 0.60)'
    : !isLight
      ? '0 2px 6px rgb(0 0 0 / 0.28), 0 12px 28px rgb(0 0 0 / 0.34)'
      : '0 2px 6px rgb(0 0 0 / 0.10), 0 10px 26px rgb(0 0 0 / 0.14)';
  const swatchRing = !isLight ? 'rgb(255 255 255 / 0.24)' : 'rgb(0 0 0 / 0.16)';

  // Neutral mid-gray checkerboard in dark/OLED so both black ink and bright strokes read clearly.
  const checkerA = !isLight ? '#747478' : '#d6d6da';
  const checkerB = !isLight ? '#8e8e92' : '#f0f0f2';

  const accentSpec = resolveAccent(accentId, { isLight, isOled, isMidDark, isMidLight });
  const presetBaseRgb = isOled ? controlPadRgb : plateRgb;
  const presetBg = isOled ? controlBg : plate;
  const presetActive = toHex(blendRgba(accentSpec.softRgb, accentSpec.softAlpha, presetBaseRgb));

  // Translucent cutout calibration: keeps canvas strokes visibly glowing through while holding >= AA contrast over
  // both white paper and dark paintings.
  const cutoutBaseRgb = isOled
    ? ([10, 10, 14] as const)
    : !isLight
      ? neutralRgb(Math.min(18, L * 0.75 + 4), 2.5)
      : neutralRgb(Math.max(85, Math.min(93, L + 3)), 1.5);
  const cutoutAlpha = isOled ? 0.6 : !isLight ? 0.6 : 0.64;
  const cutout = `rgb(${cutoutBaseRgb[0]} ${cutoutBaseRgb[1]} ${cutoutBaseRgb[2]} / ${cutoutAlpha})`;
  const cutoutInk = !isLight ? '#ffffff' : '#121317';
  const cutoutQuiet = !isLight ? 'rgb(255 255 255 / 0.76)' : 'rgb(18 19 23 / 0.72)';
  const cutoutShadow = !isLight ? '0 1px 2px rgb(0 0 0 / 0.45)' : '0 1px 1px rgb(255 255 255 / 0.5)';
  const cutoutFill =
    accentId === 'neutral'
      ? !isLight
        ? 'rgb(255 255 255 / 0.30)'
        : 'rgb(24 26 32 / 0.24)'
      : `color-mix(in srgb, ${accentSpec.accent} ${isLight ? '40%' : '50%'}, transparent)`;
  const sliderFill =
    accentId === 'neutral'
      ? `color-mix(in srgb, ${accentSpec.accent} ${isMidDark ? '24%' : '30%'}, ${track})`
      : `color-mix(in srgb, ${accentSpec.accent} ${isLight ? '30%' : '36%'}, ${track})`;
  const cutoutChip = !isLight ? 'rgb(255 255 255 / 0.16)' : 'rgb(0 0 0 / 0.10)';
  const chipBg = !isLight ? 'rgb(255 255 255 / 0.14)' : 'rgb(0 0 0 / 0.08)';
  const chipHover = !isLight ? 'rgb(255 255 255 / 0.22)' : 'rgb(0 0 0 / 0.13)';
  const danger = !isLight ? '#f06464' : '#c93636';
  const doneInk = !isLight ? '#7fd18b' : '#1f7a38';
  const okOutside = `rgb(${wellRgb[0]} ${wellRgb[1]} ${wellRgb[2]} / 0.78)`;
  const brushCardBg = !isLight ? '#2a2b30' : '#3a3c42';

  const vars: JSX.CSSProperties = {
    '--lego-plate': plate,
    '--lego-control-bg': controlBg,
    '--lego-well': well,
    '--lego-modal': modal,
    '--lego-edit-tile': editTile,
    '--lego-tile': tile,
    '--lego-dialog-ground': dialogGround,
    '--lego-swatch-ring': swatchRing,
    '--lego-preset-bg': presetBg,
    '--lego-preset-active': presetActive,
    '--lego-ink': ink,
    '--lego-quiet': quiet,
    '--lego-plate-ink': ink,
    '--lego-plate-quiet': quiet,
    '--lego-accent': accentSpec.accent,
    '--lego-accent-on': accentSpec.on,
    '--lego-accent-soft': accentSpec.soft,
    '--lego-accent-ink': accentSpec.ink,
    '--lego-hover': hover,
    '--lego-pressed': pressed,
    '--lego-track': track,
    '--lego-divider': divider,
    '--lego-shadow': shadow,
    '--lego-chrome': modal,
    '--lego-plate-line': plateLine,
    '--lego-plate-raise': plateRaise,
    '--lego-stud': stud,
    '--lego-stud-rim': studRim,
    '--lego-checker-a': checkerA,
    '--lego-checker-b': checkerB,
    '--lego-cutout': cutout,
    '--lego-cutout-blur': 'blur(12px) saturate(1.15)',
    '--lego-cutout-fill': cutoutFill,
    '--lego-slider-fill': sliderFill,
    '--lego-cutout-ink': cutoutInk,
    '--lego-cutout-quiet': cutoutQuiet,
    '--lego-cutout-shadow': cutoutShadow,
    '--lego-cutout-chip': cutoutChip,
    '--lego-chip-bg': chipBg,
    '--lego-chip-hover': chipHover,
    '--lego-danger': danger,
    '--lego-done-ink': doneInk,
    '--lego-brush-card': brushCardBg,
    '--zen-surface': well,
    '--zen-line': 'transparent',
    '--zen-shadow': 'none',
    '--oklch-outside': okOutside,
    '--bar-bg': modal,
    '--bar-ink': ink,
    '--bar-muted': quiet,
    '--bar-line': divider,
    '--bar-hover': hover,
    '--bar-active': accentSpec.soft,
    '--bar-active-ink': accentSpec.ink,
    '--bar-primary': accentSpec.accent,
    '--bar-primary-ink': accentSpec.on,
    '--bar-shadow': shadow
  };

  return {
    isLight,
    isOled,
    plate,
    controlBg,
    well,
    modal,
    editTile,
    tile,
    ink,
    accent: accentSpec.accent,
    accentOn: accentSpec.on,
    accentInk: accentSpec.ink,
    presetActive,
    vars
  };
}

/** Accent tokens resolved for the current luminance polarity and contrast band. */
type ResolvedAccent = {
  readonly accent: string;
  readonly on: string;
  readonly soft: string;
  readonly softRgb: readonly [number, number, number];
  readonly softAlpha: number;
  readonly ink: string;
};

/** Adapts each accent's solid fill, on-accent ink, soft tint, and tinted ink for dark, mid-gray, and light surfaces. */
function resolveAccent(
  id: LegoAccent,
  tone: { isLight: boolean; isOled: boolean; isMidDark: boolean; isMidLight: boolean }
): ResolvedAccent {
  if (id === 'neutral') {
    if (!tone.isLight) {
      if (tone.isMidDark) {
        return {
          accent: '#e2e4ea',
          on: '#141519',
          soft: 'rgb(0 0 0 / 0.28)',
          softRgb: [0, 0, 0],
          softAlpha: 0.28,
          ink: '#ffffff'
        };
      }

      const alpha = tone.isOled ? 0.22 : 0.16;
      return {
        accent: '#e2e4ea',
        on: '#141519',
        soft: `rgb(255 255 255 / ${alpha})`,
        softRgb: [255, 255, 255],
        softAlpha: alpha,
        ink: '#ffffff'
      };
    }

    if (tone.isMidLight) {
      return {
        accent: '#282a30',
        on: '#ffffff',
        soft: 'rgb(255 255 255 / 0.34)',
        softRgb: [255, 255, 255],
        softAlpha: 0.34,
        ink: '#0a0b0d'
      };
    }

    return {
      accent: '#282a30',
      on: '#ffffff',
      soft: 'rgb(0 0 0 / 0.11)',
      softRgb: [0, 0, 0],
      softAlpha: 0.11,
      ink: '#101114'
    };
  }

  if (id === 'teal') {
    if (!tone.isLight) {
      const alpha = tone.isMidDark ? 0.36 : tone.isOled ? 0.28 : 0.22;
      return {
        accent: '#0d8275',
        on: '#ffffff',
        soft: `rgb(13 130 117 / ${alpha})`,
        softRgb: [13, 130, 117],
        softAlpha: alpha,
        ink: tone.isMidDark ? '#e6fffb' : '#5ce0d0'
      };
    }

    const alpha = tone.isMidLight ? 0.18 : 0.14;
    return {
      accent: '#0b786c',
      on: '#ffffff',
      soft: `rgb(11 120 108 / ${alpha})`,
      softRgb: [11, 120, 108],
      softAlpha: alpha,
      ink: tone.isMidLight ? '#042e29' : '#085950'
    };
  }

  if (id === 'orange') {
    if (!tone.isLight) {
      const alpha = tone.isMidDark ? 0.36 : tone.isOled ? 0.28 : 0.22;
      return {
        accent: '#bf530c',
        on: '#ffffff',
        soft: `rgb(191 83 12 / ${alpha})`,
        softRgb: [191, 83, 12],
        softAlpha: alpha,
        ink: tone.isMidDark ? '#fff3e6' : '#ffab66'
      };
    }

    const alpha = tone.isMidLight ? 0.18 : 0.14;
    return {
      accent: '#b84c0a',
      on: '#ffffff',
      soft: `rgb(184 76 10 / ${alpha})`,
      softRgb: [184, 76, 10],
      softAlpha: alpha,
      ink: tone.isMidLight ? '#4a1b02' : '#8a3504'
    };
  }

  if (id === 'violet') {
    if (!tone.isLight) {
      const alpha = tone.isMidDark ? 0.38 : tone.isOled ? 0.3 : 0.24;
      return {
        accent: '#714ef0',
        on: '#ffffff',
        soft: `rgb(113 78 240 / ${alpha})`,
        softRgb: [113, 78, 240],
        softAlpha: alpha,
        ink: tone.isMidDark ? '#f2edff' : '#bca4ff'
      };
    }

    const alpha = tone.isMidLight ? 0.18 : 0.14;
    return {
      accent: '#633ee0',
      on: '#ffffff',
      soft: `rgb(99 62 224 / ${alpha})`,
      softRgb: [99, 62, 224],
      softAlpha: alpha,
      ink: tone.isMidLight ? '#230e5e' : '#4a28b5'
    };
  }

  // Default: blue
  if (!tone.isLight) {
    const alpha = tone.isMidDark ? 0.36 : tone.isOled ? 0.28 : 0.22;
    return {
      accent: '#2f6ee8',
      on: '#ffffff',
      soft: `rgb(47 110 232 / ${alpha})`,
      softRgb: [47, 110, 232],
      softAlpha: alpha,
      ink: tone.isMidDark ? '#eef5ff' : '#8cb8ff'
    };
  }

  const alpha = tone.isMidLight ? 0.18 : 0.14;
  return {
    accent: '#2563eb',
    on: '#ffffff',
    soft: `rgb(37 99 235 / ${alpha})`,
    softRgb: [37, 99, 235],
    softAlpha: alpha,
    ink: tone.isMidLight ? '#0a2260' : '#1741b8'
  };
}

/** Neutral RGB triple at `level` (`0..100`) with an optional small cool-blue nudge `cool` (zero at `level = 0`). */
function neutralRgb(level: number, cool = 0): readonly [number, number, number] {
  if (level <= 0) {
    return [0, 0, 0];
  }

  const base = clamp(level, 0, 100) * 2.55;
  return [
    Math.round(clamp(base - cool * 0.25, 0, 255)),
    Math.round(clamp(base, 0, 255)),
    Math.round(clamp(base + cool, 0, 255))
  ];
}

/** Source-over blends `fg` at `alpha` over opaque `bg`. */
function blendRgba(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number]
): readonly [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha))
  ];
}

/** Formats an RGB triple as `#rrggbb`. */
function toHex([r, g, b]: readonly [number, number, number]) {
  return `#${[r, g, b].map((channel) => clamp(Math.round(channel), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
