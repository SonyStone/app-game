import { curvePosition, curveValue } from '@app-game/abr-brush/sliderCurves';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { luminance, type Hsv, type WheelColor } from '../../../features/color';
import { dispatchPropertyWrite } from '../../../features/operators';
import {
  colorChannel,
  formatPropertyNumber,
  layerPropertyDefinitions,
  paintPropertyDefinitions,
  path,
  type BoundPropertyPath,
  type PropertyPath,
  type PropertyUiHints,
  type propertyOperations
} from '../../../features/properties';
import { geometricFraction, geometricValue } from '../../../shared/sliderScale';
import { pressHandlers, type Press } from '../../../shared/ui/pressHandlers';
import { ScrubNumber } from '../../../shared/ui/ScrubNumber';
import { useGrid, type createGrid } from '../grid';
import type { LegoServices } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { anyRoom, type LookSpec } from '../looks';
import { fitText, textWidth, widestText, type TextStyle } from '../textFit';
import { brushValueProjections } from './brushChannels';
import { definePart, type PartBinding, type PartGroup } from './definition';
import { LevelPicker, moveLevelFocus, NumberKeypad, unitSuffix, ValueEntryCard, type ValueLevel } from './ValueEntry';
import { createNameTag, NameTag, oneCellFace, peekHold } from './valueFaces';

/** A writable numeric property path accepted by the numeric value binder. */
export type NumericPropertyPath = PropertyPath<
  number,
  (typeof propertyOperations)[keyof typeof propertyOperations]
>;

/** Pure data entry for a numeric value part over a typed RNA property path. */
export type NumericPartProjection = {
  readonly id: string;
  readonly path: NumericPropertyPath | ((services: LegoServices) => NumericPropertyPath | undefined);
  readonly widget: 'value';
  readonly look: 'knob' | 'slider' | 'number';
  readonly group: Extract<PartGroup, 'brush-values' | 'layer-props' | 'interface'>;
  readonly section?: 'Layers';
  readonly studioOnly?: boolean;
  /** Overrides the property's UI label when the part's board name differs (e.g. "Layer opacity"). */
  readonly label?: string;
  readonly short?: string;
  /** True when the fill fraction measures from 0 while the slider floor is positive (e.g. brush opacity 1..100%). */
  readonly zeroOrigin?: boolean;
  /** Fallback canonical value and UI hints while a dynamic target is absent (e.g. a folder on Layer opacity). */
  readonly fallback?: { readonly value: number; readonly ui: PropertyUiHints };
};

/** Pure data entry for a color-channel value part projected over `path.color.value` via `colorChannel`. */
export type ColorChannelProjection = {
  readonly id: 'hue' | 'saturation' | 'brightness' | 'lightness';
  readonly path: typeof path.color.value;
  readonly space: 'hsv' | 'oklch';
  readonly channel: 'h' | 's' | 'v' | 'l';
  readonly widget: 'value';
  readonly look: 'knob' | 'slider' | 'number';
  readonly label: string;
  readonly short: string;
  readonly unit: string;
  readonly max: number;
  readonly wrap?: boolean;
};

/**
 * Shared looks resolved by looks.ts, independently of the property binding. A slider needs `sliderLength` along
 * either side, so that its thumb has somewhere to travel: two cells at every cell size the trial offers, one never.
 */
const looks: readonly LookSpec[] = [
  { id: 'knob', label: 'Knob', min: anyRoom },
  {
    id: 'slider',
    label: 'Slider',
    min: { width: sliderLength(), height: 0 },
    fits: lookFitsSlider
  },
  { id: 'number', label: 'Number', min: anyRoom }
];

const plainNumericProjections: readonly NumericPartProjection[] = [
  {
    id: 'layer-opacity',
    path: (services) => {
      const id = activeRasterId(services);
      return id ? path.layer(id).opacity : undefined;
    },
    widget: 'value',
    look: 'slider',
    group: 'layer-props',
    section: 'Layers',
    label: 'Layer opacity',
    short: 'Layer',
    fallback: { value: 1, ui: layerPropertyDefinitions.opacity.ui }
  },
  {
    id: 'size',
    path: path.brush.size,
    widget: 'value',
    look: 'slider',
    group: 'brush-values',
    label: paintPropertyDefinitions.brushSize.ui.label,
    short: paintPropertyDefinitions.brushSize.ui.short
  },
  {
    id: 'opacity',
    path: path.brush.opacity,
    widget: 'value',
    look: 'slider',
    group: 'brush-values',
    label: paintPropertyDefinitions.brushOpacity.ui.label,
    short: paintPropertyDefinitions.brushOpacity.ui.short,
    zeroOrigin: true
  }
];

const colorProjections: readonly ColorChannelProjection[] = [
  { id: 'hue', path: path.color.value, space: 'hsv', channel: 'h', widget: 'value', look: 'slider', label: 'Hue', short: 'H', unit: '°', max: 360, wrap: true },
  { id: 'saturation', path: path.color.value, space: 'hsv', channel: 's', widget: 'value', look: 'slider', label: 'Saturation', short: 'S', unit: '%', max: 100 },
  { id: 'brightness', path: path.color.value, space: 'hsv', channel: 'v', widget: 'value', look: 'slider', label: 'Brightness', short: 'B', unit: '%', max: 100 },
  { id: 'lightness', path: path.color.value, space: 'oklch', channel: 'l', widget: 'value', look: 'slider', label: 'Lightness', short: 'L', unit: '%', max: 100 }
];

/** Static value part definitions and their full-slider popups, projected from typed property paths. */
export const valueParts = [
  ...plainNumericProjections.map(defineNumericPart),
  ...colorProjections.map(defineColorChannelPart)
];

/** Studio-only definitions follow the ordinary catalogue so existing specimen positions stay stable. */
export const brushValueParts = brushValueProjections.map(defineNumericPart);

/** Defines a numeric value part from a pure property projection. Read-only paths fail loudly when bound. */
export function defineNumericPart(spec: NumericPartProjection) {
  return defineValueView(
    {
      id: spec.id,
      group: spec.group,
      section: spec.section,
      studioOnly: spec.studioOnly,
      label: spec.label ?? spec.id
    },
    (services, frame) => bindNumericProperty(services, frame, spec)
  );
}

/** Defines a value part sharing `ValuePart`'s knob/slider/number looks and full-slider popup. */
export function defineValueView(
  meta: {
    readonly id: string;
    readonly group: Extract<PartGroup, 'color-channels' | 'brush-values' | 'layer-props' | 'interface'>;
    readonly section?: 'Layers';
    readonly studioOnly?: boolean;
    readonly label: string;
  },
  bind: (services: LegoServices, frame: PartBinding) => ValueBinding
) {
  return definePart({
    kind: `value:${meta.id}`,
    family: 'value',
    group: meta.group,
    section: meta.section ?? 'Values',
    studioOnly: meta.studioOnly,
    label: meta.label,
    defaultSpan: { columns: 4, rows: 1 },
    looks: { looks, auto: (room) => (lookFitsSlider(room) ? 'slider' : 'knob') },
    needs: bind,
    View: ValuePart,
    popup: {
      needs: bind,
      View: (props) => (
        <div class={styles.popupSlider}>
          <ValuePart {...props} look="slider" span={popupSliderSpan} />
        </div>
      )
    }
  });
}

/** Builds the controlled `ValuePart` props from a binder's reactive observations and guarded gesture callbacks. */
export function buildValueBinding(
  frame: PartBinding,
  spec: {
    readonly id: string;
    readonly label: () => string;
    readonly short: () => string;
    readonly unit: () => string;
    readonly active?: () => boolean;
    readonly min: () => number;
    readonly max: () => number;
    readonly step?: () => number | undefined;
    readonly levels?: () => readonly (ValueLevel & { fraction: number })[] | undefined;
    readonly scale?: () => 'log' | undefined;
    readonly wrap?: boolean;
    readonly value: () => number;
    readonly fraction: () => number;
    readonly format: (value: number) => string;
    readonly color?: () => string;
    readonly track?: () => string;
    readonly onStart: () => void;
    readonly onInput: (fraction: number) => void;
    readonly onNumberInput: (value: number) => void;
    readonly onNumberCommit: (value: number) => void;
    readonly onCommit: () => void;
    readonly onCancel: () => void;
  }
) {
  const active = spec.active ?? (() => true);
  const step = spec.step ?? (() => undefined);
  return {
    id: spec.id,
    get label() { return frame.label ?? spec.label(); },
    get short() { return frame.label ?? spec.short(); },
    get unit() { return spec.unit(); },
    get span() { return frame.span; },
    get look() { return frame.look; },
    get number() { return roundedValue(spec.value(), step()); },
    get fraction() { return spec.fraction(); },
    get max() { return spec.max(); },
    get min() { return spec.min(); },
    get active() { return active(); },
    get step() { return step(); },
    get levels() { return spec.levels?.(); },
    get scale() { return spec.scale?.(); },
    wrap: spec.wrap,
    get text() { return active() ? spec.format(spec.value()) : '—'; },
    get knobNumber() { return active() ? `${roundedValue(spec.value(), step())}` : '—'; },
    get texts() {
      return formatValueTexts(active() ? [spec.value(), spec.min(), spec.max()] : undefined, step(), spec.format);
    },
    get color() { return spec.color?.(); },
    get track() { return spec.track?.(); },
    onStart: frame.command(spec.onStart),
    onInput: frame.command(spec.onInput),
    onNumberInput: frame.command(spec.onNumberInput),
    onNumberCommit: frame.command(spec.onNumberCommit),
    onCommit: frame.command(spec.onCommit),
    onCancel: frame.command(spec.onCancel),
    onOpen: (anchor: Element) => frame.onPopup(anchor, { kind: 'part', partKind: frame.kind })
  };
}

/** Controlled view contract shared by all value parts. */
export type ValueBinding = ReturnType<typeof buildValueBinding>;

/**
 * The span of a one-row slider of the value part `kind` just long enough to show its full name beside its value
 * chip, as a part lifted from the brush studio takes; `undefined` for a kind that is no value part.
 */
export function namedSliderSpan(
  kind: string,
  services: LegoServices,
  minimumSpan: ReturnType<typeof createGrid>['minimumSpan']
) {
  let label: string;
  let chip: string[];
  const numeric = [...plainNumericProjections, ...brushValueProjections].find((entry) => `value:${entry.id}` === kind);
  if (numeric) {
    const target = typeof numeric.path === 'function' ? numeric.path(services) : numeric.path;
    const bound = target ? services.properties.bind(target) : undefined;
    const hints = bound?.ui() ?? numeric.fallback?.ui;
    const active = bound?.available() ?? numeric.fallback !== undefined;
    const current = bound ? bound.display.toDisplay(bound.read()) : fallbackDisplay(numeric.fallback);
    chip = formatValueTexts(
      active ? [current, hints?.min ?? 0, hints?.max ?? 1] : undefined,
      hints?.step,
      (value) => formatNumericDisplay(value, bound, hints)
    ).chip;
    label = numeric.label ?? hints?.label ?? numeric.id;
  } else {
    const color = colorProjections.find((entry) => `value:${entry.id}` === kind);
    if (!color) {
      return undefined;
    }

    const projected = projectColor(services, color);
    const scale = color.channel === 'h' ? 1 : 100;
    chip = formatValueTexts(
      [projected.read() * scale, 0, color.max],
      undefined,
      (value) => `${roundedValue(value)}${unitSuffix(color.unit)}`
    ).chip;
    label = color.label;
  }

  const length =
    2 * labelPadding + captionInset + labelGap + chipLength(chip) + textWidth(label, sliderCaptionStyle) + 1;
  return { columns: minimumSpan({ width: length, height: 0 }).columns, rows: 1 };
}

/**
 * What a value part shows in its room, each decided by whether its text fits (see `textFit.ts`), never by a size
 * threshold. `widths` are those of the widest texts the value takes (see `valueTextWidths`).
 *
 * - Number look: the field must hold the widest number. Beside it the caption shows the full name when it fits, the
 *   short name when only that does, and none otherwise; the unit shows when it fits too. Without a caption the field
 *   takes the compact type and padding.
 * - Slider look, along its long side: the value chip shows whenever the chip with the widest text fits between the
 *   label's paddings, so the number never vanishes while its chip fits; the name shows beside it, full or short, when
 *   both fit with the gap between them.
 * - Knob look: the value with its unit when that fits the knob's face, the number alone otherwise.
 */
export function valueCaptions(part: {
  width: number;
  height: number;
  vertical: boolean;
  /** The cell edge in CSS pixels, which sizes the knob's face. */
  cell: number;
  label: string;
  short: string;
  unit: string;
  widths: ReturnType<typeof valueTextWidths>;
}) {
  const unit = unitSuffix(part.unit);
  const unitWidth = unit ? widestText([unit], unitStyle) + unitPadding : 0;
  const full = numberBorder + part.widths.number;
  const caption = fitText(
    part.width - 2 * numberPadding - numberGap - full - unitWidth,
    numberCaptionStyle,
    part.label,
    part.short
  );
  const compactRoom = part.width - 2 * compactPadding - numberBorder - 2 * compactInset - part.widths.compactNumber;

  const length = part.vertical ? part.height : part.width;
  const padding = part.vertical ? verticalLabelPadding : labelPadding;
  const chipWidth = Math.max(chipMinimum, part.widths.chip + chipInset);
  const chip = chipWidth + 2 * padding + 1 <= length;
  const sliderCaption = chip
    ? fitText(length - 2 * padding - chipWidth - labelGap - captionInset, sliderCaptionStyle, part.label, part.short)
    : undefined;

  const face = Math.min(knobFace, part.cell - knobInset);

  return {
    caption,
    unit: caption !== undefined ? unit !== '' : unit !== '' && compactRoom - unitWidth >= 1,
    chip,
    sliderCaption,
    bareKnob: part.widths.knob + 1 > face
  };
}

/**
 * The widths in CSS pixels of the widest of `texts` a value can show (see `formatValueTexts`): as its chip and its
 * knob set them, and its bare numbers in the number look's full and compact type.
 */
export function valueTextWidths(texts: ReturnType<typeof formatValueTexts>) {
  return {
    chip: widestText(texts.chip, chipStyle),
    knob: widestText(texts.chip, knobStyle),
    number: widestText(texts.numbers, numberStyle),
    compactNumber: widestText(texts.numbers, compactNumberStyle)
  };
}

/** Removes binary multiplication noise from stepped UI values. */
export function roundedValue(value: number, step = 1) {
  const decimals = (String(step).split('.')[1] ?? '').length;
  return Number((Math.round(value / step) * step).toFixed(decimals));
}

type BoundNumeric = BoundPropertyPath<NumericPropertyPath>;

function defineColorChannelPart(spec: ColorChannelProjection) {
  return defineValueView(
    { id: spec.id, group: 'color-channels', label: spec.label },
    (services, frame) => bindColorChannel(services, frame, spec)
  );
}

/**
 * One numeric binder for all scalar, layer, and brush-setting number parts. Reads UI hints, display conversions,
 * commit policy, and write commands directly from `properties.bind(path)`, using `binding.begin()` for on-release
 * edits so each drag settles in one undo step and keeps its captured target across selection changes.
 */
function bindNumericProperty(
  services: LegoServices,
  frame: PartBinding,
  spec: NumericPartProjection
): ValueBinding {
  const bound: () => BoundNumeric | undefined =
    typeof spec.path === 'function'
      ? createMemo(() => {
          const target = (spec.path as (s: LegoServices) => NumericPropertyPath | undefined)(services);
          return target ? assertWritable(services.properties.bind(target), spec.id) : undefined;
        })
      : (() => {
          const fixed = assertWritable(services.properties.bind(spec.path), spec.id);
          return () => fixed;
        })();

  type ActiveEdit = {
    readonly binding: BoundNumeric;
    readonly session: NonNullable<ReturnType<NonNullable<BoundNumeric['begin']>>>;
    readonly initial: number;
    changed: boolean;
  };
  const [edit, setEdit] = createSignal<ActiveEdit>();
  let activeEdit: ActiveEdit | undefined;
  let startCanonical = 0;

  const hints = () => bound()?.ui() ?? spec.fallback?.ui;
  const active = createMemo(() => bound()?.available() ?? spec.fallback !== undefined);
  const min = createMemo(() => hints()?.min ?? 0);
  const max = createMemo(() => hints()?.max ?? 1);
  const step = createMemo(() => hints()?.step);
  const unit = createMemo(() => hints()?.unit ?? '');
  const scale = createMemo(() => (hints()?.curve === 'log' ? ('log' as const) : undefined));
  const label = createMemo(() => spec.label ?? hints()?.label ?? spec.id);
  const short = createMemo(() => spec.short ?? hints()?.short ?? label());

  const displayValue = createMemo(() => {
    if (!active()) {
      return 0;
    }

    const currentEdit = edit();
    if (currentEdit) {
      return currentEdit.binding.display.toDisplay(currentEdit.session.read());
    }

    const current = bound();
    return current ? current.display.toDisplay(current.read()) : fallbackDisplay(spec.fallback);
  });

  const toFraction = (of: number) => numericToFraction(of, min(), max(), hints(), spec.zeroOrigin);
  const fromFraction = (fraction: number) => numericFromFraction(fraction, min(), max(), hints());
  const snap = (next: number) =>
    hints()?.levels?.reduce((best, level) => (Math.abs(level.value - next) < Math.abs(best.value - next) ? level : best))
      .value ?? next;
  const levels = createMemo(() =>
    active() ? hints()?.levels?.map((level) => ({ ...level, fraction: toFraction(level.value) })) : undefined
  );

  function dispatchCommit(session: ActiveEdit['session']) {
    const command = session.commit();
    if (command) {
      void services.operators.dispatch(command.id, command.params, { source: 'part' });
    }
  }

  function clearEdit(cancel = false) {
    const running = activeEdit;
    activeEdit = undefined;
    setEdit(undefined);
    if (cancel) {
      running?.session.cancel();
    }

    return running;
  }

  function writeLive(nextDisplay: number) {
    if (!active()) {
      return;
    }

    const target = activeEdit?.binding ?? bound();
    if (!target) {
      return;
    }

    const canonical = target.display.fromDisplay(nextDisplay);
    if (activeEdit) {
      activeEdit.changed = !Object.is(canonical, activeEdit.initial);
      activeEdit.session.preview(canonical);
      return;
    }

    if (target.begin) {
      const initial = target.read();
      activeEdit = { binding: target, session: target.begin(), initial, changed: !Object.is(canonical, initial) };
      setEdit(activeEdit);
      activeEdit.session.preview(canonical);
      return;
    }

    dispatchPropertyWrite(services.operators, target, canonical, 'part');
  }

  function finishEdit(explicitDisplay?: number) {
    const running = clearEdit();
    if (running && (explicitDisplay === undefined || running.changed)) {
      if (explicitDisplay !== undefined) {
        running.session.preview(running.binding.display.fromDisplay(explicitDisplay));
      }

      dispatchCommit(running.session);
      return;
    }

    running?.session.cancel();
    const current = explicitDisplay !== undefined && active() ? bound() : undefined;
    if (!current) {
      return;
    }

    const canonical = current.display.fromDisplay(explicitDisplay!);
    if (current.begin) {
      const session = current.begin();
      session.preview(canonical);
      dispatchCommit(session);
      return;
    }

    dispatchPropertyWrite(services.operators, current, canonical, 'part');
  }

  return buildValueBinding(frame, {
    id: spec.id,
    label,
    short,
    unit,
    active,
    min,
    max,
    step,
    levels,
    scale,
    value: displayValue,
    fraction: () => toFraction(displayValue()),
    format: (display) => formatNumericDisplay(display, bound(), hints()),
    onStart() {
      clearEdit(true);
      const current = bound();
      if (!current) {
        return;
      }

      if (current.begin) {
        activeEdit = { binding: current, session: current.begin(), initial: current.read(), changed: false };
        setEdit(activeEdit);
      } else {
        startCanonical = current.read();
      }
    },
    onInput: (next) => writeLive(snap(fromFraction(next))),
    onNumberInput: writeLive,
    onNumberCommit: finishEdit,
    onCommit: () => finishEdit(),
    onCancel() {
      if (clearEdit(true)) {
        return;
      }

      const current = bound();
      if (current && !current.begin && active()) {
        dispatchPropertyWrite(services.operators, current, startCanonical, 'part');
      }
    }
  });
}

/**
 * One color-channel binder for Hue, Saturation, Brightness and Lightness over `path.color.value` via `colorChannel`.
 * Preserves HSV and OKLCH picker intent through black/white and restores both intent and color on drag cancel.
 */
function bindColorChannel(
  services: LegoServices,
  frame: PartBinding,
  spec: ColorChannelProjection
): ValueBinding {
  const colorProp = services.properties.bind(spec.path);
  const scale = spec.channel === 'h' ? 1 : 100;
  const projected = projectColor(services, spec);
  const setIntent = (intent: Hsv | WheelColor) => {
    if (spec.space === 'hsv') {
      services.color.hsv.setIntent(intent as Hsv);
    } else {
      services.color.oklch.setIntent(intent as WheelColor);
    }
  };
  const value = () => projected.read() * scale;
  const format = (display: number) => `${roundedValue(display)}${unitSuffix(spec.unit)}`;
  let start: { base: Hsv | WheelColor; color: string } | undefined;

  function write(display: number, base?: Hsv | WheelColor) {
    const { color, intent } = projected.compose(display / scale, base as never);
    setIntent(intent);
    dispatchPropertyWrite(services.operators, colorProp, color, 'part');
  }

  function remember() {
    // A typed value writes the color in this same event, and the color reads its old value until it settles.
    onSettled(() => {
      void services.operators.dispatch('color.remember', { color: colorProp.read() }, { source: 'part' });
    });
  }

  return buildValueBinding(frame, {
    id: spec.id,
    label: () => spec.label,
    short: () => spec.short,
    unit: () => spec.unit,
    min: () => 0,
    max: () => spec.max,
    wrap: spec.wrap,
    value,
    fraction: () => value() / spec.max,
    format,
    color: colorProp.read,
    track() {
      if (spec.space === 'oklch') {
        return gradient(Array.from({ length: 11 }, (_, index) => projected.compose(index / 10).color));
      }

      const stops = spec.channel === 'h' ? [0, 60, 120, 180, 240, 300, 360] : [0, 1];
      return gradient(stops.map((stop) => projected.compose(stop).color));
    },
    onStart() {
      start = { base: projected.coordinates(), color: colorProp.read() };
    },
    onInput(fraction) {
      write(spec.wrap ? Math.min(359.9, fraction * 360) : fraction * spec.max, start?.base);
    },
    onNumberInput: (next) => write(next, start?.base),
    onNumberCommit(next) {
      write(next);
      remember();
    },
    onCommit: remember,
    onCancel() {
      if (start) {
        setIntent(start.base);
        services.operators.dispatch('color.restore', { color: start.color }, { source: 'part' });
      }
    }
  });
}

/** The LEGO look translates cells into the controlled input's orientation and captions. */
function ValuePart(props: ValueBinding) {
  const grid = useGrid();
  const [element, setElement] = createSignal<HTMLDivElement>();
  const [size, setSize] = createSignal<DOMRectReadOnly>();
  // A brush-studio row fills the detail pane. Its width can differ from the part it drops.
  if (typeof ResizeObserver !== 'undefined') {
    createResizeObserver(element, (rect) => setSize(rect));
  }
  const width = () => size()?.width || grid.length(props.span.columns);
  const height = () => size()?.height || grid.length(props.span.rows);
  const vertical = () => props.span.rows > props.span.columns;
  // A new value re-decides the captions only when its text takes another width.
  const widths = createMemo(() => valueTextWidths(props.texts), { equals: sameWidths });
  const captions = createMemo(() =>
    valueCaptions({
      width: width(),
      height: height(),
      vertical: vertical(),
      cell: grid.cell(),
      label: props.label,
      short: props.short,
      unit: props.unit,
      widths: widths()
    })
  );
  // A knob, and a number look without room for its caption, name their value on their face and in a tag.
  const face = createMemo(() =>
    props.look === 'knob' || (props.look === 'number' && captions().caption === undefined)
      ? oneCellFace(props.look, { width: width(), height: height() }, props)
      : undefined
  );
  const tag = createNameTag();
  return (
    <div
      ref={setElement}
      class={styles.valueState}
      aria-disabled={props.active ? 'false' : 'true'}
      data-inactive={!props.active ? '' : undefined}
      onPointerDown={(event) => {
        tag.onPointerDown(event);
        if (!props.active) {
          event.stopPropagation();
          event.preventDefault();
        }
      }}
      {...tag.handlers}
    >
      <ValueControl
        {...props}
        vertical={vertical()}
        caption={captions().caption}
        unit={captions().unit ? props.unit : undefined}
        sliderCaption={captions().sliderCaption}
        chip={captions().chip}
        knobText={captions().bareKnob ? props.knobNumber : props.text}
        face={face()}
      />
      <Show when={face() && tag.shown() && element()}>
        {(anchor) => <NameTag anchor={anchor()} label={props.label} value={props.text} />}
      </Show>
    </div>
  );
}

/**
 * Controlled knob, slider or scrub field. Input callbacks edit live; commit records the settled edit; cancel
 * restores the exact captured value. This component has no session, registry, cells or storage knowledge.
 *
 * A slider wide enough to name its value shows the value in a chip at its end. A press on the track sets the value
 * where it is and slides it; a tap on the chip (a press that moves less than a tap's distance) leaves the value and
 * opens number entry anchored to the slider: a keypad (`NumberKeypad`), or for a value with named levels a picker of
 * them (`LevelPicker`). A drag that starts on the chip slides the value from where it was, without a jump. Entry
 * commits once, as one edit, and is open only while the part is live: a board in edit mode keeps its parts inert.
 */
function ValueControl(
  props: Omit<ValueBinding, 'span' | 'unit'> & {
    vertical: boolean;
    caption?: string;
    unit?: string;
    sliderCaption?: string;
    /** Whether the slider shows its value chip; see `valueCaptions`. */
    chip: boolean;
    /** What the knob's face shows. */
    knobText: string;
    /** How a knob or a captionless number look names its value on its face; see `oneCellFace`. */
    face?: ReturnType<typeof oneCellFace>;
  }
) {
  let start = 0;
  /** Whether the press in progress began on the value chip, which slides only once it moves as no tap does. */
  let fromChip = false;
  /** The element number entry is anchored to while it is open. */
  const [entry, setEntry] = createSignal<Element>();
  const begin = () => {
    start = props.fraction;
    props.onStart();
  };
  const set = (value: number) => props.onInput(Math.max(0, Math.min(1, value)));
  const scrub = pressHandlers({
    start: () => {
      if (!props.active) {
        return false;
      }

      begin();
    },
    move: (press) => set(start + (press.point.x - press.start.x - (press.point.y - press.start.y)) / 300),
    end: props.onCommit,
    cancel: props.onCancel,
    tap: (press, event) => {
      // A press held without moving only shows the name tag.
      if (event.timeStamp - press.time < peekHold) {
        props.onOpen(press.target);
      }
    }
  });
  const slide = pressHandlers({
    start: (press, event) => {
      if (!props.active) {
        return false;
      }

      fromChip = event.target instanceof Element && event.target.closest('[data-value-chip]') !== null;
      begin();
      if (!fromChip) {
        set(trackFraction(press));
      }
    },
    move: (press) => {
      if (!fromChip) {
        set(trackFraction(press));
      } else if (press.moved) {
        set(start + chipDelta(press));
      }
    },
    end: props.onCommit,
    cancel: props.onCancel,
    tap: (press) => {
      props.onCommit();
      if (fromChip) {
        setEntry(press.target);
      }
    }
  });

  function trackFraction(press: Press) {
    const rect = press.target.getBoundingClientRect();
    return props.vertical
      ? (rect.bottom - press.point.y) / Math.max(1, rect.height)
      : (press.point.x - rect.left) / Math.max(1, rect.width);
  }

  /** The fraction of the track a drag from the chip has covered. */
  function chipDelta(press: Press) {
    const rect = press.target.getBoundingClientRect();
    return props.vertical
      ? (press.start.y - press.point.y) / Math.max(1, rect.height)
      : (press.point.x - press.start.x) / Math.max(1, rect.width);
  }

  const enter = (value: number) => {
    setEntry(undefined);
    props.onStart();
    props.onNumberCommit(value);
  };
  /** The keypad's key handler, which it hands over as it is made; see `NumberKeypad`'s `keys`. */
  let keypadKeys: ((event: KeyboardEvent) => boolean) | undefined;

  return (
    <>
      <Show
        when={props.look !== 'number'}
        fallback={
          <div
            class={styles.number}
            data-compact={!props.caption ? '' : undefined}
            data-face={props.face?.name ? '' : undefined}
            style={props.face?.name ? faceOffsets(props.face) : undefined}
          >
            <Show when={props.caption}>
              <span class={styles.numberCaption}>{props.caption}</span>
            </Show>
            <Show when={props.face?.name}>{(name) => <span class={styles.faceName}>{name()}</span>}</Show>
            <Show when={props.active} fallback={<span class={styles.numberDash}>—</span>}>
              <ScrubNumber
                label={props.label}
                disabled={!props.active}
                step={props.step}
                value={props.number}
                min={props.min}
                max={props.max}
                unit={props.unit && unitSuffix(props.unit)}
                scale={props.scale}
                wrap={props.wrap}
                onStart={props.onStart}
                onCancel={props.onCancel}
                onInput={props.onNumberInput}
                onChange={props.onNumberCommit}
              />
            </Show>
          </div>
        }
      >
        <Show
          when={props.look !== 'knob'}
          fallback={
            <div
              class={styles.knob}
              role="slider"
              aria-label={props.label}
              aria-valuenow={Math.round(props.fraction * 100)}
              aria-valuetext={props.text}
              data-face={props.face?.name ? '' : undefined}
              style={{
                '--fraction': `${props.fraction * 360}deg`,
                ...(props.face?.name ? faceOffsets(props.face) : {}),
                '--swatch': props.color,
                '--swatch-ink': props.color && luminance(props.color) < 0.4 ? '#ffffff' : undefined
              }}
              {...scrub}
            >
              <span class={props.face?.name ? styles.stackFace : styles.knobFace}>
                <Show when={props.face?.name}>{(name) => <span class={styles.faceName}>{name()}</span>}</Show>
                <span class={styles.faceNumber}>{props.knobText}</span>
              </span>
            </div>
          }
        >
          <div
            class={[styles.slider, props.vertical && styles.vertical, props.track !== undefined && styles.colored]}
            role="slider"
            aria-label={props.label}
            aria-orientation={props.vertical ? 'vertical' : 'horizontal'}
            aria-valuenow={Math.round(props.fraction * 100)}
            aria-valuetext={props.text}
            data-levels={props.levels ? '' : undefined}
            data-entry={entry() ? '' : undefined}
            style={{
              '--fraction': `${props.fraction * 100}%`,
              '--track-to': props.vertical ? 'top' : 'right',
              background: props.track
            }}
            {...slide}
          >
            <span class={styles.fill} />
            <Show when={props.levels}>{(levels) => <LevelTicks levels={levels()} vertical={props.vertical} />}</Show>
            <span class={styles.thumb} />
            <Show when={props.chip}>
              <span class={styles.sliderLabel}>
                <span>{props.sliderCaption}</span>
                <span
                  class={styles.valueChip}
                  data-value-chip
                  title={props.active ? (props.levels ? 'Tap to choose a level' : 'Tap to type a value') : undefined}
                >
                  {props.text}
                </span>
              </span>
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={entry()}>
        {(anchor) => (
          <ValueEntryCard
            anchor={anchor()}
            label={props.label}
            onCancel={() => setEntry(undefined)}
            onKey={(event) => (props.levels ? moveLevelFocus(event) : (keypadKeys?.(event) ?? false))}
          >
            <Show
              when={props.levels}
              fallback={
                <NumberKeypad
                  label={props.label}
                  value={props.number}
                  min={props.min}
                  max={props.max}
                  step={props.step}
                  unit={props.unit ? unitSuffix(props.unit) : ''}
                  onCommit={enter}
                  onCancel={() => setEntry(undefined)}
                  keys={(handler) => (keypadKeys = handler)}
                />
              }
            >
              {(levels) => <LevelPicker label={props.label} levels={levels()} value={props.number} onChoose={enter} />}
            </Show>
          </ValueEntryCard>
        )}
      </Show>
    </>
  );
}

/**
 * A level slider's marks: a tick at each level, and the zones after the first tinted, with a line where each begins,
 * so Smoothing's strong levels above 15 read apart from the others.
 */
function LevelTicks(props: { levels: readonly (ValueLevel & { fraction: number })[]; vertical: boolean }) {
  const edge = (fraction: number) =>
    props.vertical ? { bottom: `${fraction * 100}%` } : { left: `${fraction * 100}%` };
  const zones = createMemo(() =>
    props.levels.flatMap((level, index) => {
      const previous = props.levels[index - 1];
      return previous && previous.zone !== level.zone
        ? [{ zone: level.zone, from: (previous.fraction + level.fraction) / 2 }]
        : [];
    })
  );

  return (
    <span class={styles.levelTicks} aria-hidden="true">
      <For each={zones()}>
        {(zone) => <span class={styles.levelZoneMark} data-zone={zone.zone} style={edge(zone.from)} />}
      </For>
      <For each={props.levels}>{(level) => <span class={styles.levelTick} style={edge(level.fraction)} />}</For>
    </span>
  );
}

/** Projects one HSV or OKLCH channel over `path.color.value` using the session's picker intent. */
function projectColor(services: LegoServices, spec: ColorChannelProjection) {
  const colorProp = services.properties.bind(spec.path);
  return spec.space === 'hsv'
    ? colorChannel.hsv(colorProp, spec.channel as keyof Hsv, services.color.hsv.read)
    : colorChannel.oklch(colorProp, 'l', services.color.oklch.wheel);
}

/** Fails loudly when an untyped caller projects a read-only property path into an editable value part. */
function assertWritable(binding: BoundNumeric, id: string): BoundNumeric {
  if (!binding.write) {
    throw new TypeError(`Value projection ${id} requires a writable property path`);
  }

  return binding;
}

/** Formats a numeric display value using the property's display formatter, appending unit suffixes when unformatted. */
function formatNumericDisplay(
  display: number,
  bound: BoundNumeric | undefined,
  hints: PropertyUiHints | undefined
) {
  const rounded = roundedValue(display, hints?.step);
  if (bound) {
    const text = bound.display.format(bound.display.fromDisplay(rounded));
    return hints?.format ? text : `${text}${unitSuffix(hints?.unit ?? '')}`;
  }

  if (hints?.format) {
    const scale = hints.format === 'percent' ? 100 : hints.format === 'degrees' ? 180 / Math.PI : 1;
    return formatPropertyNumber(rounded / scale, hints.format);
  }

  return `${rounded}${unitSuffix(hints?.unit ?? '')}`;
}

function formatValueTexts(
  values: readonly number[] | undefined,
  step: number | undefined,
  format: (value: number) => string
) {
  return {
    chip: values ? values.map(format) : ['—'],
    numbers: values ? values.map((value) => `${roundedValue(value, step)}`) : ['—']
  };
}

function numericToFraction(
  value: number,
  min: number,
  max: number,
  hints: PropertyUiHints | undefined,
  zeroOrigin?: boolean
) {
  if (hints?.points) {
    return curvePosition(hints.points, value);
  }

  if (hints?.curve === 'log') {
    return geometricFraction(value, min, max);
  }

  if (zeroOrigin) {
    return value / (max || 1);
  }

  return (value - min) / (max - min || 1);
}

function numericFromFraction(fraction: number, min: number, max: number, hints: PropertyUiHints | undefined) {
  if (hints?.points) {
    return curveValue(hints.points, fraction);
  }

  if (hints?.curve === 'log') {
    return geometricValue(fraction, min, max);
  }

  return min + fraction * (max - min);
}

function fallbackDisplay(fallback: NumericPartProjection['fallback']) {
  if (!fallback) {
    return 0;
  }

  const scale = fallback.ui.displayScale ?? (fallback.ui.format === 'percent' ? 100 : 1);
  return fallback.value * scale;
}

/** The active raster layer's ID; undefined while a folder is active. */
function activeRasterId(s: LegoServices) {
  return s.document.state().layers.find((layer) => layer.id === s.document.state().activeId)?.id;
}

/** The least length in CSS pixels along which a value shows as a slider. */
function sliderLength() {
  return 56;
}

/** Whether a value part with `room` is long enough for a slider. */
function lookFitsSlider(room: { width: number; height: number }) {
  return Math.max(room.width, room.height) >= sliderLength();
}

/** The face's spacing as the CSS of `.stackFace` and a named `.number` reads it; see `oneCellFace`. */
function faceOffsets(face: ReturnType<typeof oneCellFace>) {
  return {
    '--face-ring': `${face.ring}px`,
    '--face-gap': `${face.gap}px`,
    '--face-name-offset': `${face.nameOffset}px`,
    '--face-number-offset': `${face.numberOffset}px`
  };
}

function sameWidths(a: ReturnType<typeof valueTextWidths>, b: ReturnType<typeof valueTextWidths>) {
  return a.chip === b.chip && a.knob === b.knob && a.number === b.number && a.compactNumber === b.compactNumber;
}

/** The length of a value chip that holds the widest of `texts`. */
function chipLength(texts: readonly string[]) {
  return Math.max(chipMinimum, widestText(texts, chipStyle) + chipInset);
}

function gradient(stops: readonly string[]) {
  return `linear-gradient(to var(--track-to), ${stops.join(', ')})`;
}

/** The span a value's popup slider shows at, as `.popupSlider` lays it out: room for the longest name and its value. */
const popupSliderSpan = { columns: 7, rows: 1 };

/** How the number look sets its caption, number and unit (see `.number`, `.numberCaption` and `ScrubNumber`). */
const numberCaptionStyle: TextStyle = { size: 12, weight: 600 };
const numberStyle: TextStyle = { size: 13, tabular: true };
const compactNumberStyle: TextStyle = { size: 11, tabular: true };
const unitStyle: TextStyle = { size: 11 };
const numberPadding = 4;
const numberGap = 2;
const compactPadding = 2;
const compactInset = 1;
const numberBorder = 2;
const unitPadding = 8;

/** How a slider sets its name and value chip (see `.sliderLabel` and `.valueChip`). */
const sliderCaptionStyle: TextStyle = { size: 13, weight: 600 };
const chipStyle: TextStyle = { size: 13, weight: 600, tabular: true };
const labelPadding = 10;
const verticalLabelPadding = 8;
const labelGap = 16;
const captionInset = 10;
const chipInset = 16;
const chipMinimum = 30;

/** How a knob sets its value on its face (see `.knob`): a circle of at most `knobFace`, `knobInset` inside the cell. */
const knobStyle: TextStyle = { size: 12, weight: 600 };
const knobFace = 32;
const knobInset = 4;
