import type { PreviewVariant } from '@app-game/paint-core/preview/protocol';
import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { brushKind, brushOwnName, PresetStroke } from '../../../features/brush-library';
import { path } from '../../../features/properties';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import { useGrid } from '../grid';
import type { LegoServices } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { actionNameStyle, fitText, type TextStyle } from '../textFit';
import { definePart, type PartBinding } from './definition';

/** Presets share one static binding; only the stored suffix selects the library entry. */
export const presetPart = definePart({
  kind: 'preset:*',
  family: 'preset',
  group: 'brush',
  section: 'Brushes',
  label: 'Brush',
  icon: 'brush',
  defaultSpan: { columns: 3, rows: 2 },
  endsMenu: true,
  lends: true,
  needs: (s, f) => presetNeeds(s, f),
  View: PresetPart
});

/**
 * The brushes used before the one in use, the latest first: a painting goes round a few brushes, and each is a press
 * away here without the library.
 */
export const recentBrushParts = [1, 2].map((place) =>
  definePart({
    kind: `brush:recent-${place}`,
    family: 'action',
    group: 'brush',
    section: 'Brushes',
    label: place === 1 ? 'Last brush' : 'Brush before last',
    icon: 'brush',
    defaultSpan: { columns: 1, rows: 1 },
    endsMenu: true,
    lends: true,
    needs: (s, f) => presetNeeds(s, f, () => s.presets.recentBrushes()[place - 1]),
    View: PresetPart
  })
);

/**
 * Picks the sample gesture that fits a preset tile's sample area cleanly:
 * - `'dab'` for square/narrow boxes (1×1, 1×2, or the 1-cell sample beside a horizontal tile's name),
 * - `'short'` for compact medium tiles (e.g. 2×1, 2×2 named),
 * - `'stroke'` for wide strips (3×2 and wider).
 */
export function presetSampleVariant(width: number, height: number): PreviewVariant {
  const aspect = width / Math.max(1, height);
  if (aspect < 1.25 || width < 56) {
    return 'dab';
  }

  if (aspect < 2.15 && width < 110) {
    return 'short';
  }

  return 'stroke';
}

/**
 * Controlled library sample. Its renderer owns only cacheable preview resources and releases them on disposal. From
 * `largePreset` pixels high the sample fills the part over the brush's name; lower, a one-cell sample stands beside
 * it. The name shows as `presetCaption` shortens it for the room; a tile too small for any of it has a brush glyph in the
 * sample's corner instead. The sample draws the
 * brush as it draws now, edits not yet saved included; a dot in the top right corner marks a brush so changed.
 */
export function PresetPart(
  props: ReturnType<typeof presetNeeds> & {
    /** What the part is called instead of its brush, as the way into the library. */
    label?: string;
    /** Takes the press instead of choosing the brush; the tile then shows a mark that it opens something. */
    onOpen?: (anchor: Element) => void;
  }
) {
  const { cell, length } = useGrid();
  let tile!: HTMLButtonElement;
  const [palette, setPalette] = createSignal<{ normal: string; active: string; ink: string }>();
  const large = () => length(props.span.rows) >= largePreset;
  const caption = () =>
    props.preset &&
    (large()
      ? presetCaption(props.preset.name, length(props.span.columns) - 2 * largeNameInset, largeNameStyle)
      : presetCaption(
          props.preset.name,
          length(props.span.columns) - length(1) - rowNameGap(cell()) - rowNameInset - (props.onOpen ? opensMark : 0),
          actionNameStyle
        ));
  const height = () => length(props.span.rows) - (large() && caption() ? 22 : 0);
  const sampleWidth = () => (large() || !caption() ? length(props.span.columns) : length(1));
  const variant = () => {
    const fitting = presetSampleVariant(sampleWidth(), height());
    // One touch of a brush that only moves or softens paint shows nothing.
    return fitting === 'dab' && props.preset && movesPaint.has(brushKind(props.preset.settings)) ? 'short' : fitting;
  };

  // The preview engine accepts hex colors only; read the CSS palette after mount and whenever theme options change.
  const readPalette = () => {
    if (!tile) {
      return;
    }

    const computed = getComputedStyle(tile);
    const normal = computed.getPropertyValue('--lego-preset-bg').trim() || computed.getPropertyValue('--lego-tile').trim();
    const active = computed.getPropertyValue('--lego-preset-active').trim();
    const ink = computed.getPropertyValue('--lego-ink').trim();
    setPalette((current) =>
      current && current.normal === normal && current.active === active && current.ink === ink
        ? current
        : { normal, active, ink }
    );
  };
  onSettled(readPalette);
  createEffect(() => [props.themeKey], readPalette);

  const sampleBackground = () => (props.active ? palette()?.active : palette()?.normal);
  // In the catalog the samples stay as they are while the paint color changes: they show brushes, not the next stroke.
  const sampleColor = () =>
    props.catalog && palette()
      ? palette()!.ink
      : readableStrokeColor(props.color, sampleBackground(), palette()?.ink);

  return (
    <button
      ref={tile}
      data-pen-button
      type="button"
      class={[styles.preset, large() && styles.large]}
      data-active={props.active ? '' : undefined}
      aria-pressed={props.active ? 'true' : 'false'}
      aria-label={props.label ?? `${props.preset?.name ?? 'Brush'}${props.modified ? ', modified' : ''}`}
      title={props.label ? `${props.label}: ${props.preset?.name ?? ''}` : props.modified ? `${props.preset?.name ?? 'Brush'}: changed, not saved` : props.preset?.name}
      disabled={!props.preset && !props.pinned}
      onClick={(event) => (props.onOpen ? props.onOpen(event.currentTarget) : props.choose())}
    >
      <Show
        when={props.preset}
        fallback={<span class={styles.unknown}>{props.pinned ? '?' : <SketchIcon name="brush" size={16} />}</span>}
      >
        {(preset) => (
          <>
            <span
              class={styles.sample}
              style={{ width: large() || !caption() ? '100%' : `${length(1)}px`, height: `${height()}px` }}
            >
              <PresetStroke
                preset={preset()}
                resources={props.resources}
                variant={variant()}
                color={sampleColor()}
                height={height()}
                background={sampleBackground()}
                overrideColor
                passing={!props.catalog}
              />
            </span>
            <Show when={caption()} fallback={<BrushMark />}>
              {(shown) => <span class={styles.name}>{shown()}</span>}
            </Show>
            <Show when={props.onOpen && caption()}>
              <span class={styles.presetOpens} aria-hidden="true">
                <SketchIcon name="down" size={12} />
              </span>
            </Show>
            <Show when={props.modified}>
              <span class={styles.presetModified} aria-hidden="true" />
            </Show>
          </>
        )}
      </Show>
    </button>
  );
}

/**
 * The name of a brush as `room` pixels show it set in `style`: whole where it fits, else without the pack it comes
 * from, as "Animator Pencil" for "Kyle's Drawing Box - Animator Pencil", which the tile cuts with an ellipsis where even
 * that is longer. Undefined only where the room would hold no more than a few letters.
 */
export function presetCaption(name: string, room: number, style: TextStyle) {
  const own = brushOwnName(name);
  return fitText(room, style, name, own) ?? (room >= shortestCaption ? own : undefined);
}

/** The least room, in CSS pixels, in which the start of a name still tells a brush from its neighbours. */
const shortestCaption = 40;

/**
 * The brush glyph in a corner of a sample shown without its name, so that a nameless one-cell sample reads as a brush
 * rather than a swatch or a texture.
 */
function BrushMark() {
  return (
    <span class={styles.presetMark} aria-hidden="true">
      <SketchIcon name="brush" size={12} />
    </span>
  );
}

/**
 * Keeps the brush dab/stroke visible when the chosen paint color blends into the tile background (for instance a black
 * brush on a dark or OLED plate, or white paint on a light plate) by falling back to the theme's primary ink.
 */
function readableStrokeColor(color: string, background: string | undefined, fallbackInk: string | undefined) {
  if (!background || !fallbackInk) {
    return color;
  }

  const fgLum = hexRelativeLuminance(color);
  const bgLum = hexRelativeLuminance(background);
  if (fgLum === undefined || bgLum === undefined) {
    return color;
  }

  const [hi, lo] = fgLum >= bgLum ? [fgLum, bgLum] : [bgLum, fgLum];
  if ((hi + 0.05) / (lo + 0.05) < 2.2) {
    return fallbackInk;
  }

  return color;
}

function hexRelativeLuminance(hex: string) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) {
    return undefined;
  }

  const raw = match[1]!;
  const channels = [0, 2, 4].map((offset) => {
    const normalized = Number.parseInt(raw.slice(offset, offset + 2), 16) / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

const movesPaint: ReadonlySet<ReturnType<typeof brushKind>> = new Set(['smudge', 'mixer', 'sharpen', 'blur']);

/** The height in CSS pixels from which a preset stacks its sample over its name. */
const largePreset = 60;
/** How `.preset.large` sets a name under its sample: its type and its inset from the tile's sides. */
const largeNameStyle: TextStyle = { size: 13, weight: 600 };
const largeNameInset = 8;
/** The room the mark of a tile that opens something takes after its name. */
const opensMark = 14;
/** The space a lower tile, whose name is set as an action's, keeps after the name. */
const rowNameInset = 4;

/** From a sample one `cell` wide to its name, which starts under the captions of actions: 20 px icon, 6 px gap. */
function rowNameGap(cell: number) {
  return (cell - 20) / 2 + 20 + 6 - cell;
}

/** The binding of a part that shows the preset `presetId` names, its kind's suffix by default, and paints with it. */
export function presetNeeds(
  services: LegoServices,
  frame: PartBinding,
  presetId?: () => string | undefined
) {
  const id = () => (presetId ? presetId() ?? '' : frame.kind.slice('preset:'.length));
  const foreground = services.properties.bind(path.color.value);
  return {
    /** The part stands for one preset for good, and says so once that is gone. */
    pinned: presetId === undefined,
    /** The preset as it draws now, with its unsaved changes, so its sample follows every edit. */
    get preset() {
      const saved = services.presets.all().find((preset) => preset.id === id());
      return saved && services.presets.drawn(saved);
    },
    get modified() {
      return services.presets.modified(id());
    },
    get color() {
      return foreground.read();
    },
    get span() {
      return frame.span;
    },
    /** The part is a sample of itself in the catalog, not one to paint with. */
    get catalog() {
      return frame.mode === 'preview';
    },
    /** The tool in use paints or erases with this preset. */
    get active() {
      const tool = services.tools.current();
      return (
        services.tools.preset() === id() &&
        (tool === 'brush' || tool === 'eraser')
      );
    },
    get themeKey() {
      return `${services.workspace.luminance()}:${services.workspace.accent()}`;
    },
    resources: services.presets.resources,
    choose: frame.command(() => services.operators.dispatch('brush.choosePreset', { id: id() }, { source: 'part' }))
  };
}
