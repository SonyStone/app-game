import { GpuFace } from './GpuFace';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show, useContext } from 'solid-js';
import {
  gamutMasks,
  harmonies,
  HarmonyField,
  MaskField,
  maskPolygon,
  toDisk,
  WheelDisk,
  type Harmony
} from '../../features/color-wheel';
import guideStyles from '../../shared/ui/PickerGuides.module.css';
import { ColorDisc, hexToHsv, type Hsv, hsvToHex, luminance } from '../../features/color';
import { CoolorusWheel } from '../../features/coolorus-wheel';
import { HueTriangle } from '../../features/hue-triangle';
import { PickerScale } from '../../shared/ui/createPickerPixels';
import { pressHandlers, type Press } from '../../shared/ui/pressHandlers';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { type Span } from './board';
import { useGrid } from './grid';
import type { LegoServices } from './LegoServices';
import styles from './LegoStudio.module.css';
import { anyRoom, type LookSpec } from './looks';
import { fits, legoMonoFamily, type TextStyle } from './textFit';

/** Controlled color editing callbacks: input is live, commit records only a settled color. */
export type ColorInputProps = {
  color: string;
  onInput: (color: string) => void;
  onCommit: (color: string) => void;
};

/** Controlled color picker inputs. Commands are supplied by the binding, never by a session read. */
export type PickerProps = ColorInputProps & {
  oklch: Pick<LegoServices['color']['oklch'], 'wheel' | 'edit' | 'settings' | 'update'> & { settle: () => void };
  coolorus: LegoServices['color']['coolorus'];
};

/**
 * The color parts, Procreate's Colors and the Desktop color panel taken apart: a swatch that opens a panel of its
 * own, a picker ("wheel") in one of the library's looks, the foreground and background pair, the hex field, the color
 * history and a palette. Each fills its cells and works on the session's brush color; the hue, saturation and
 * brightness are value parts (see `parts.tsx`). Pickers and swatches remember the colors they set in the history.
 */

/**
 * The picker's looks: Zen's disc, the saturation and brightness square and the OKLCH disk at any size, the hue
 * triangle and Coolorus once there is room for their controls, 140 and 188 CSS pixels square. The OKLCH disk's
 * lightness, harmony and gamut mask are parts of their own (`value:lightness`, `color:harmony`, `color:mask`).
 */
export const wheelLooks: readonly WheelLook[] = [
  { id: 'disc', label: 'Disc', min: anyRoom, width: 232, Picker: Disc },
  { id: 'square', label: 'Square', min: anyRoom, Picker: Square },
  { id: 'triangle', label: 'Triangle', min: { width: 140, height: 140 }, width: 236, Picker: Triangle },
  { id: 'wheel', label: 'OKLCH disk', min: anyRoom, width: 248, Picker: OklchDisk },
  { id: 'coolorus', label: 'Coolorus', min: { width: 188, height: 188 }, width: 240, Picker: Coolorus }
];

/**
 * A picker look: `width` is its natural width in CSS pixels, at which it lays itself out before being scaled into
 * its cells; a look without one fills its cells as they are.
 */
type WheelLook = LookSpec & { width?: number; Picker: (props: PickerProps) => JSX.Element };

/** The picker's look until the user chooses one. */
export const autoWheelLook = () => 'disc';

/** The picker in `look` (see `wheelLooks`), filling a part of `span`. */
export function WheelPart(props: PickerProps & { look: string; span: Span }) {
  const { length } = useGrid();
  // Keyed: another look is another picker, with state of its own.
  const look = () => wheelLooks.find((candidate) => candidate.id === props.look) ?? wheelLooks[0]!;

  return (
    <Show when={look()} keyed>
      {(found) => {
        const Picker = found.Picker;
        return found.width === undefined ? (
          <Picker {...props} />
        ) : (
          <Fitted width={found.width} box={{ width: length(props.span.columns), height: length(props.span.rows) }}>
            <Picker {...props} />
          </Fitted>
        );
      }}
    </Show>
  );
}

/**
 * The brush color as a swatch, with its hex where the hex fits. A tap opens the swatch's own panel (`onOpen`), which
 * the user fills with parts like any other.
 */
export function SwatchPart(props: {
  span: Span;
  color: string;
  /** The brush paints with the clear color; the swatch shows it in place of `color`. */
  clear?: boolean;
  open?: boolean;
  onOpen: (anchor: Element) => void;
}) {
  const grid = useGrid();
  const color = () => props.color;

  return (
    <button
      type="button"
      class={[styles.color, props.clear && styles.clearColor]}
      style={{ position: 'relative', background: props.clear ? undefined : color(), color: luminance(color()) > 0.4 ? '#1c1c1e' : '#ffffff' }}
      aria-label={props.clear ? 'Clear color' : `Color ${color()}`}
      aria-expanded={props.open ? 'true' : 'false'}
      onClick={(event) => props.onOpen(event.currentTarget)}
    >
      <Show when={!props.clear}>
        <GpuFace recipe="studio.swatch" data={color()} inset="calc(100% - 7px) 4px 3px" />
      </Show>
      <Show when={!props.clear && fits(color(), hexStyle, grid.length(props.span.columns) - 2 * swatchInset)}>
        <span class={styles.name}>{color()}</span>
      </Show>
    </button>
  );
}

/** How `.color` sets the swatch's hex, `swatchInset` from its sides. */
const hexStyle: TextStyle = { size: 13, weight: 600, family: legoMonoFamily };
const swatchInset = 8;

/**
 * The foreground color before the background one, as Photoshop and Procreate show them: overlapping in a square
 * part, side by side once `pairSideBySide` pixels wide, each named where both names fit their halves. Tapping the
 * background color swaps the two.
 */
export function PairPart(props: {
  span: Span;
  colors: { foreground: string; background: string };
  /** The brush paints with the clear color, shown in place of the foreground. */
  clear?: boolean;
  swap: () => void;
}) {
  const grid = useGrid();
  const background = () => props.colors.background;
  const width = () => grid.length(props.span.columns);
  const named = () =>
    width() >= pairSideBySide &&
    fits('Foreground', pairNameStyle, width() / 2 - pairHalfInset) &&
    fits('Background', pairNameStyle, width() / 2 - pairHalfInset);

  return (
    <div class={[styles.pair, width() >= pairSideBySide && styles.pairWide]}>
      <span
        class={[styles.pairForeground, props.clear && styles.clearColor]}
        style={{ background: props.clear ? undefined : props.colors.foreground }}
        role="img"
        aria-label={props.clear ? 'Foreground color: clear' : 'Foreground color'}
      >
        <Show when={named() && !props.clear}>
          <span style={{ color: luminance(props.colors.foreground) > 0.4 ? '#1c1c1e' : '#ffffff' }}>Foreground</span>
        </Show>
      </span>
      <button
        type="button"
        class={styles.pairBackground}
        style={{ background: background() }}
        aria-label="Background color: swap with the foreground"
        title="Background color · tap to swap"
        onClick={props.swap}
      >
        <Show when={named()}>
          <span style={{ color: luminance(background()) > 0.4 ? '#1c1c1e' : '#ffffff' }}>Background</span>
        </Show>
      </button>
    </div>
  );
}

/**
 * The clear color: a tap paints with it, so that the brush in use erases with its own tip, size and pressure, and a tap
 * again, or choosing any color, goes back to painting.
 */
export function ClearPart(props: { on: boolean; disabled: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      data-pen-button
      class={[styles.clearSwatch, styles.clearColor]}
      aria-label="Clear color"
      aria-pressed={props.on ? 'true' : 'false'}
      title={props.disabled ? 'This brush cannot erase' : 'Clear color: erase with the current brush, or hold it while you draw · C'}
      disabled={props.disabled}
      onClick={props.toggle}
    />
  );
}

/** One color to go back to: a press paints with it. Empty until another color was used. */
export function RecentColorPart(props: { color: string | undefined; label: string; hint: string; onPress: () => void }) {
  return (
    <button
      type="button"
      data-pen-button
      class={styles.clearSwatch}
      style={{ background: props.color }}
      aria-label={props.color ? `${props.label}: ${props.color}` : props.label}
      title={`${props.label}${props.hint}`}
      disabled={props.color === undefined}
      onClick={props.onPress}
    />
  );
}

/** The width from which the pair stands side by side: two cells at every cell size the trial offers. */
const pairSideBySide = 56;
/** How `.pair` sets a name, and the pixels a half loses to its insets and a little air around its name. */
const pairNameStyle: TextStyle = { size: 11, weight: 600 };
const pairHalfInset = 6 + 4;

/**
 * The brush color as `#rrggbb` to read or type; Enter or leaving the field applies it, a wrong entry is undone. Where
 * the code does not fit the field whole, the field shows the color itself under a "#" until it takes focus, when the
 * code shows for typing.
 */
export function HexPart(props: ColorInputProps & { span: Span }) {
  const grid = useGrid();
  const pictured = () => !fits(props.color, hexFieldStyle, grid.length(props.span.columns) - hexFieldChrome);

  return (
    <label
      class={styles.hex}
      data-pictured={pictured() ? '' : undefined}
      style={{
        '--hex-color': props.color,
        '--hex-mark': luminance(props.color) > 0.4 ? '#1c1c1e' : '#ffffff'
      }}
    >
      <input
        aria-label="Hex color"
        spellcheck={false}
        value={props.color}
        onChange={(event) => {
          const parsed = parseHex(event.currentTarget.value);
          event.currentTarget.value = parsed ?? props.color;
          if (parsed) {
            props.onInput(parsed);
            props.onCommit(parsed);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur();
          }
        }}
      />
      <Show when={pictured()}>
        <span class={styles.hexMark} aria-hidden="true">
          #
        </span>
      </Show>
    </label>
  );
}

/** How `.hex` sets the code, and the pixels its insets, the field's padding and its border take beside it. */
const hexFieldStyle: TextStyle = { size: 12, weight: 600, family: legoMonoFamily };
const hexFieldChrome = 2 * 3 + 2 * 3 + 2;

/**
 * The recently used colors, newest first, as round chips filling the part as many as fit at about `chipPitch` pixels
 * each way, the places no color has taken yet outlined; a tap paints in one. Before any color is used, the first place
 * shows a clock turned back, so the empty history still says what it is.
 */
export function HistoryPart(props: ColorInputProps & { span: Span; colors: readonly string[] }) {
  const grid = useGrid();
  const across = () => chipsAlong(grid.length(props.span.columns));
  const down = () => chipsAlong(grid.length(props.span.rows));
  const count = () => across() * down();
  const colors = () => props.colors.slice(0, count());

  return (
    <Chips columns={across()} rows={down()} label="Color history" round>
      <For each={colors()}>
        {(color) => (
          <Chip
            color={color}
            current={props.color}
            onChoose={() => {
              props.onInput(color);
              props.onCommit(color);
            }}
          />
        )}
      </For>
      <For each={Array.from({ length: count() - colors().length })}>
        {(_, index) => (
          <span class={[styles.chip, styles.slot]} aria-hidden="true">
            <Show when={colors().length === 0 && index() === 0}>
              <SketchIcon name="recent" size={16} />
            </Show>
          </span>
        )}
      </For>
    </Chips>
  );
}

/**
 * Procreate's default palette, as many chips as fit at about `chipPitch` pixels each way; when they run out first,
 * the rows grow to fill the part. A one-cell palette, which would show only the palette's first neutrals, shows four
 * of its hues two by two instead, so that it reads as a palette rather than a swatch: as chips where four fit, and
 * where only one would fit, smaller than a chip should be. Each still paints in its color.
 */
export function PalettePart(props: ColorInputProps & { span: Span }) {
  const grid = useGrid();
  const across = () => chipsAlong(grid.length(props.span.columns));
  const sampled = () => props.span.columns === 1 && props.span.rows === 1;
  const colors = () =>
    sampled() ? paletteSample : defaultPalette.slice(0, across() * chipsAlong(grid.length(props.span.rows)));
  const columns = () => (sampled() ? 2 : across());

  return (
    <Chips
      columns={columns()}
      rows={Math.ceil(colors().length / columns())}
      label="Palette"
      small={sampled() && across() === 1}
    >
      <For each={colors()}>
        {(color) => (
          <Chip
            color={color}
            current={props.color}
            onChoose={() => {
              props.onInput(color);
              props.onCommit(color);
            }}
          />
        )}
      </For>
    </Chips>
  );
}

/** The palette's hues a one-cell palette shows, red, yellow, green and blue, so that it reads as a palette. */
const paletteSample = ['#c4463a', '#e6b93d', '#7aa05a', '#3d6a8c'];

/**
 * The OKLCH disk's harmony list, filling the part; its caption shows where it fits above the list. Where the chosen
 * harmony's name does not fit the list, the part shows the harmony instead (see `HarmonyGlyph`) over a list that still
 * opens on a press.
 */
export function HarmonyPart(props: {
  span: Span;
  settings: ReturnType<LegoServices['color']['oklch']['settings']>;
  onSettings: LegoServices['color']['oklch']['update'];
}) {
  return (
    <GuideField
      span={props.span}
      caption="Harmony"
      choice={harmonies[props.settings.harmony].label}
      glyph={<HarmonyGlyph harmony={props.settings.harmony} />}
    >
      <HarmonyField settings={props.settings} onSettings={props.onSettings} />
    </GuideField>
  );
}

/**
 * The OKLCH disk's gamut mask list, filling the part; its caption shows where it fits above the list. Where the chosen
 * mask's name does not fit, the part shows the mask's shape (see `MaskGlyph`) over a list that still opens on a press.
 */
export function MaskPart(props: Parameters<typeof HarmonyPart>[0]) {
  return (
    <GuideField
      span={props.span}
      caption="Gamut mask"
      choice={props.settings.mask === 'custom' ? 'Custom' : gamutMasks[props.settings.mask].label}
      glyph={<MaskGlyph settings={props.settings} />}
    >
      <MaskField settings={props.settings} onSettings={props.onSettings} />
    </GuideField>
  );
}

/**
 * A guide's list as a part (see `.wheelField`): a list one cell less its insets high, under its `caption` where the
 * part has the height for a line of it and the width for its text. Where the list cannot show its `choice` whole, the
 * part shows `glyph` instead, the list laid invisibly over it to take presses and keys.
 */
function GuideField(props: { span: Span; caption: string; choice: string; glyph: JSX.Element; children: JSX.Element }) {
  const grid = useGrid();
  const width = () => grid.length(props.span.columns) - 2 * guideInset;
  const captioned = () =>
    grid.length(props.span.rows) - 2 * guideInset >=
      guideCaptionStyle.size * guideCaptionLine + guideGap + grid.cell() - 8 &&
    fits(props.caption, guideCaptionStyle, width());
  const pictured = () => !fits(props.choice, guideChoiceStyle, width() - guideChoiceChrome);

  return (
    <div
      class={[guideStyles.guides, styles.wheelField]}
      data-captioned={captioned() && !pictured() ? '' : undefined}
      data-pictured={pictured() ? '' : undefined}
    >
      {props.children}
      <Show when={pictured()}>{props.glyph}</Show>
    </div>
  );
}

/** How `.wheelField` sets a guide's caption over its list. */
const guideCaptionStyle: TextStyle = { size: 11 };
const guideCaptionLine = 1.3;
const guideGap = 4;
const guideInset = 4;
/** How a guide's list sets its choice, and the pixels its padding and arrow take beside it. */
const guideChoiceStyle: TextStyle = { size: 13 };
const guideChoiceChrome = 28;

/**
 * A harmony as the icons draw (see `SketchIcon`): the wheel's rim, and a spoke from its centre to a dot for the chosen
 * color and for each color the harmony adds. With no harmony chosen it draws a triad unlit, in the quiet ink, so that
 * the part still says what it chooses.
 */
export function HarmonyGlyph(props: { harmony: Harmony }) {
  const shown = () => (props.harmony === 'none' ? 'triad' : props.harmony);
  const dots = () => [0, ...harmonies[shown()].offsets].map((hue) => toDisk({ h: hue, s: 1 }));

  return (
    <svg
      class={styles.guideGlyph}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-glyph={`harmony:${props.harmony}`}
      data-unlit={props.harmony === 'none' ? '' : undefined}
    >
      <circle cx="12" cy="12" r={glyphRim} />
      <For each={dots()}>
        {(dot) => (
          <>
            <path d={`M12 12L${12 + dot.x * glyphRim} ${12 + dot.y * glyphRim}`} />
            <circle class={styles.guideDot} cx={12 + dot.x * glyphRim} cy={12 + dot.y * glyphRim} r="2.3" />
          </>
        )}
      </For>
    </svg>
  );
}

/**
 * A gamut mask as the icons draw: the wheel's rim with the mask's shape shaded in it. With no mask chosen it draws the
 * triad mask unlit, in the quiet ink, so that the part still says what it chooses.
 */
export function MaskGlyph(props: {
  settings: Pick<ReturnType<LegoServices['color']['oklch']['settings']>, 'mask' | 'maskAngle' | 'customMask'>;
}) {
  const shape = () =>
    (props.settings.mask === 'none'
      ? maskPolygon('triangle', 0)
      : maskPolygon(props.settings.mask, props.settings.maskAngle, props.settings.customMask)
    )
      .map(
        (point, index) =>
          `${index ? 'L' : 'M'}${(12 + point.x * glyphRim).toFixed(2)} ${(12 + point.y * glyphRim).toFixed(2)}`
      )
      .join('');

  return (
    <svg
      class={styles.guideGlyph}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-glyph={`mask:${props.settings.mask}`}
      data-unlit={props.settings.mask === 'none' ? '' : undefined}
    >
      <circle cx="12" cy="12" r={glyphRim} />
      <Show when={shape()}>{(d) => <path class={styles.guideShape} d={`${d()}Z`} />}</Show>
    </svg>
  );
}

/** The radius of the wheel's rim in a guide's glyph, in the icons' 24-unit box. */
const glyphRim = 9;

/**
 * `children` laid out `width` pixels wide and scaled, keeping proportions, to fit `box`; never more than half again
 * as large, where canvases would blur. The pickers read presses through their scaled bounding boxes, so they work
 * at any scale.
 */
function Fitted(props: { width: number; box: { width: number; height: number }; children: JSX.Element }) {
  const parentScale = useContext(PickerScale);
  const [inner, setInner] = createSignal<HTMLElement>();
  const [height, setHeight] = createSignal(props.width);
  createResizeObserver(inner, (_rect, element) => setHeight(Math.max(1, (element as HTMLElement).offsetHeight)));
  const scale = createMemo(() => Math.min(props.box.width / props.width, props.box.height / height(), 1.5));
  const displayedScale = createMemo(() => parentScale() * scale());

  return (
    <div class={styles.fitted}>
      <div ref={setInner} style={{ width: `${props.width}px`, scale: `${scale()}` }}>
        <PickerScale value={displayedScale}>{props.children}</PickerScale>
      </div>
    </div>
  );
}

function Disc(props: PickerProps) {
  return (
    <div class={styles.pickerSurface}>
      <ColorDisc color={props.color} onInput={props.onInput} onCommit={props.onCommit} />
    </div>
  );
}

/**
 * Saturation left to right and brightness bottom to top for the brush color's hue, filling the part, as in
 * Procreate's Classic picker. Greys and black keep the hue they were reached from.
 */
function Square(props: PickerProps) {
  const hsv = createMemo<Hsv>((previous) =>
    previous && hsvToHex(previous) === props.color ? previous : hexToHsv(props.color, previous)
  );
  /** The hue when the press began, which a drag through black must not lose. */
  let hue = 0;
  let latest = '';
  const apply = (press: Press) => {
    const rect = press.target.getBoundingClientRect();
    const s = Math.min(1, Math.max(0, (press.point.x - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, 1 - (press.point.y - rect.top) / rect.height));
    latest = hsvToHex({ h: hue, s, v });
    props.onInput(latest);
  };
  const press = pressHandlers({
    start: (started) => {
      hue = hsv().h;
      apply(started);
    },
    move: apply,
    end: () => props.onCommit(latest),
    tapDistance: 0
  });

  return (
    <div
      class={styles.square}
      role="group"
      aria-label="Saturation and brightness"
      aria-description={`Saturation ${Math.round(hsv().s * 100)}%, brightness ${Math.round(hsv().v * 100)}%`}
      style={{ '--hue': hsvToHex({ h: hsv().h, s: 1, v: 1 }) }}
      {...press}
    >
      <span
        class={styles.squareThumb}
        style={{ left: `${hsv().s * 100}%`, top: `${(1 - hsv().v) * 100}%`, background: props.color }}
      />
    </div>
  );
}

function Triangle(props: PickerProps) {
  return (
    <div class={styles.pickerSurface}>
      <HueTriangle color={props.color} onChange={props.onInput} onSettle={() => props.onCommit(props.color)} />
    </div>
  );
}

/** The OKLCH disk alone, on the session's shared OKLCH color and guides; see the session-owned OKLCH binding. */
function OklchDisk(props: PickerProps) {
  const oklch = props.oklch;

  return (
    <div class={styles.pickerSurface}>
      <WheelDisk
        wheel={oklch.wheel()}
        color={props.color}
        onEdit={oklch.edit}
        onSettle={oklch.settle}
        settings={oklch.settings()}
        onSettings={oklch.update}
      />
    </div>
  );
}

function Coolorus(props: PickerProps) {
  const { settings, update } = props.coolorus;

  return (
    <div class={styles.pickerSurface}>
      <CoolorusWheel
        color={props.color}
        onChange={props.onInput}
        onSettle={() => props.onCommit(props.color)}
        settings={settings()}
        onSettings={update}
      />
    </div>
  );
}

/**
 * How many color chips lie along `length` CSS pixels of a part: one per `chipPitch` past the chips' 3 px inset, at
 * least one. Two to a cell at the reference cell size, and never so many that a chip turns too small for a pen.
 */
export function chipsAlong(length: number) {
  return Math.max(1, Math.floor((length - 3) / chipPitch));
}

/** The least distance in CSS pixels from one color chip to the next. */
const chipPitch = 20;

/** Chips in `columns` and `rows`, filling the part; `small` chips sit closer together. */
function Chips(props: {
  columns: number;
  rows: number;
  label: string;
  round?: boolean;
  small?: boolean;
  children: JSX.Element;
}) {
  return (
    <div
      class={[styles.chips, props.round && styles.round, props.small && styles.smallChips]}
      role="group"
      aria-label={props.label}
      style={{
        'grid-template-columns': `repeat(${props.columns}, minmax(0, 1fr))`,
        'grid-template-rows': `repeat(${props.rows}, minmax(0, 1fr))`
      }}
    >
      {props.children}
    </div>
  );
}

function Chip(props: { color: string; current: string; onChoose: () => void }) {
  const active = () => props.color.toLowerCase() === props.current.toLowerCase();

  return (
    <button
      type="button"
      class={styles.chip}
      data-current={active() ? '' : undefined}
      style={{ background: props.color }}
      aria-label={props.color}
      aria-pressed={active() ? 'true' : 'false'}
      title={props.color}
      onClick={props.onChoose}
    />
  );
}

/** `#rgb` or `#rrggbb`, with or without `#`, as lowercase `#rrggbb`; `undefined` for anything else. */
function parseHex(text: string) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!match) {
    return undefined;
  }

  const digits = match[1]!.length === 3 ? [...match[1]!].map((digit) => digit + digit).join('') : match[1]!;
  return `#${digits.toLowerCase()}`;
}

/** Procreate-like default palette: neutrals, earth tones, then muted and saturated hues, ten to a row. */
const defaultPalette = [
  '#000000',
  '#262626',
  '#4d4d4d',
  '#737373',
  '#999999',
  '#bfbfbf',
  '#e0e0e0',
  '#ffffff',
  '#5a3a22',
  '#a7795a',
  '#d9c4a5',
  '#efeae1',
  '#c4463a',
  '#e0703a',
  '#e6b93d',
  '#f2d06b',
  '#7aa05a',
  '#3d8a7a',
  '#9fd3c7',
  '#3d6a8c',
  '#8fb3e0',
  '#5a4e9a',
  '#9a4e8a',
  '#e88aa0',
  '#d7263d',
  '#f46036',
  '#2e86ab',
  '#1b998b',
  '#344b66',
  '#262329'
];
