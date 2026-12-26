import { curvePosition, curveValue } from '@app-game/abr-brush/sliderCurves';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createMemo, createRoot, createSignal, For, merge, onSettled, Show, untrack } from 'solid-js';
import { luminance, type Hsv, type WheelColor } from '../../../features/color';
import { dispatchPropertyWrite } from '../../../features/operators';
import {
  colorChannel,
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
import { offerStrokeValue, type StrokeValue } from '../../../shared/ui/strokeValues';
import { useGrid, type createGrid } from '../grid';
import type { LegoServices } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { anyRoom, type LookSpec } from '../looks';
import { fitText, textWidth, widestText, type TextStyle } from '../textFit';
import { brushValueProjections } from './brushChannels';
import { definePart, type PartBinding, type PartGroup, type PartProperty } from './definition';
import { LevelPicker, moveLevelFocus, NumberKeypad, unitSuffix, ValueEntryCard, type ValueLevel } from './ValueEntry';
import { createNameTag, NameTag, oneCellFace, peekHold } from './valueFaces';

/** A writable numeric property path accepted by the numeric value binder. */
export type NumericPropertyPath = PropertyPath<
  number,
  (typeof propertyOperations)[keyof typeof propertyOperations]
>;

/**
 * What a numeric value part edits: a typed property path, or a symbolic target the binder resolves again whenever
 * the selection moves, such as the active layer's or folder's opacity.
 */
export type NumericPartTarget = NumericPropertyPath | { readonly layer: 'active'; readonly field: 'opacity' };

/** Pure data entry for a numeric value part over a typed RNA property path. */
export type NumericPartProjection = {
  readonly id: string;
  readonly path: NumericPartTarget;
  readonly group: Extract<PartGroup, 'brush-values' | 'layer-props' | 'interface'>;
  readonly section?: 'Layers';
  readonly studioOnly?: boolean;
  /** Overrides the property's UI label when the part's board name differs (e.g. "Layer opacity"). */
  readonly label?: string;
  readonly short?: string;
  /** True when the fill fraction measures from 0 while the slider floor is positive (e.g. brush opacity 1..100%). */
  readonly zeroOrigin?: boolean;
};

/** Pure data entry for a color-channel value part projected over `path.color.value` via `colorChannel`. */
export type ColorChannelProjection = {
  readonly id: 'hue' | 'saturation' | 'brightness' | 'lightness';
  readonly space: 'hsv' | 'oklch';
  readonly channel: 'h' | 's' | 'v' | 'l';
  readonly label: string;
  readonly short: string;
  readonly unit: string;
  readonly max: number;
  readonly wrap?: boolean;
};

/**
 * A value part's state and gestures as its binder computes them, apart from the cell that shows it (see
 * `frameValue`). Numbers are in display units. Gestures: `onStart` begins an edit; `onInput` (a track fraction) and
 * `onNumberInput` preview it; `onCommit` settles it and `onCancel` restores the value at its start; `onNumberCommit`
 * settles a typed or scrubbed number as one edit.
 */
export type ValueModel = {
  readonly id: string;
  readonly label: string;
  readonly short: string;
  readonly unit: string;
  readonly active: boolean;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly levels?: readonly (ValueLevel & { fraction: number })[];
  readonly scale?: 'log';
  readonly wrap?: boolean;
  readonly value: number;
  /** Where the value sits along the track, from 0 to 1. */
  readonly fraction: number;
  /** The preset's own value while this one is another, to return to, and where it sits along the track. */
  readonly saved?: { value: number; fraction: number };
  readonly format: (value: number) => string;
  /** A swatch for the knob's face. */
  readonly color?: string;
  /** A CSS background for the slider's track. */
  readonly track?: string;
  readonly onStart: () => void;
  readonly onInput: (fraction: number) => void;
  readonly onNumberInput: (value: number) => void;
  readonly onNumberCommit: (value: number) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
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

/** The binders of the value part kinds defined so far (declared before the catalogue below defines them), for measuring a part off the board (`namedSliderSpan`). */
const valueBinders = new Map<string, (services: LegoServices) => ValueModel>();

const plainNumericProjections: readonly NumericPartProjection[] = [
  {
    id: 'layer-opacity',
    path: { layer: 'active', field: 'opacity' },
    group: 'layer-props',
    section: 'Layers',
    label: 'Layer opacity',
    short: 'Layer'
  },
  {
    id: 'size',
    path: path.brush.size,
    group: 'brush-values',
    label: paintPropertyDefinitions.brushSize.ui.label,
    short: paintPropertyDefinitions.brushSize.ui.short
  },
  {
    id: 'opacity',
    path: path.brush.opacity,
    group: 'brush-values',
    label: paintPropertyDefinitions.brushOpacity.ui.label,
    short: paintPropertyDefinitions.brushOpacity.ui.short,
    zeroOrigin: true
  }
];

const colorProjections: readonly ColorChannelProjection[] = [
  { id: 'hue', space: 'hsv', channel: 'h', label: 'Hue', short: 'H', unit: '°', max: 360, wrap: true },
  { id: 'saturation', space: 'hsv', channel: 's', label: 'Saturation', short: 'S', unit: '%', max: 100 },
  { id: 'brightness', space: 'hsv', channel: 'v', label: 'Brightness', short: 'B', unit: '%', max: 100 },
  { id: 'lightness', space: 'oklch', channel: 'l', label: 'Lightness', short: 'L', unit: '%', max: 100 }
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
      label: spec.label ?? spec.id,
      property: spec.path
    },
    (services) => bindNumericProperty(services, spec)
  );
}

/**
 * Defines a value part sharing `ValuePart`'s knob/slider/number looks and full-slider popup. `bind` computes the
 * part's `ValueModel` and must not depend on the cell, so `namedSliderSpan` can measure the part off the board.
 */
export function defineValueView(
  meta: {
    readonly id: string;
    readonly group: Extract<PartGroup, 'color-channels' | 'brush-values' | 'layer-props' | 'interface'>;
    readonly section?: 'Layers';
    readonly studioOnly?: boolean;
    readonly label: string;
    readonly property?: PartProperty;
  },
  bind: (services: LegoServices) => ValueModel
) {
  const kind = `value:${meta.id}`;
  valueBinders.set(kind, bind);
  const needs = (services: LegoServices, frame: PartBinding) => frameValue(frame, bind(services));
  return definePart({
    kind,
    family: 'value',
    group: meta.group,
    section: meta.section ?? 'Values',
    studioOnly: meta.studioOnly,
    label: meta.label,
    property: meta.property,
    defaultSpan: { columns: 4, rows: 1 },
    looks: { looks, auto: (room) => (lookFitsSlider(room) ? 'slider' : 'knob') },
    needs,
    View: ValuePart,
    popup: {
      needs,
      View: (props) => (
        <div class={styles.popupSlider}>
          <ValuePart {...props} look="slider" span={popupSliderSpan} />
        </div>
      )
    }
  });
}

/** Controlled view contract shared by all value parts. */
export type ValueBinding = ReturnType<typeof frameValue>;

/**
 * The span of a one-row slider of the value part `kind` just long enough to show its full name beside its value
 * chip, as a part lifted from the brush studio takes; `undefined` for a kind that is no value part. Binds the part's
 * model for the measurement only.
 */
export function namedSliderSpan(
  kind: string,
  services: LegoServices,
  minimumSpan: ReturnType<typeof createGrid>['minimumSpan']
) {
  const bind = valueBinders.get(kind);
  if (!bind) {
    return undefined;
  }

  const length = createRoot((dispose) => {
    try {
      return untrack(() => {
        const value = bind(services);
        const chip = chipLength(valueTexts(value).chip);
        return 2 * labelPadding + captionInset + labelGap + chip + textWidth(value.label, sliderCaptionStyle) + 1;
      });
    } finally {
      dispose();
    }
  });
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
 * The widths in CSS pixels of the widest of `texts` a value can show (see `valueTexts`): as its chip and its
 * knob set them, and its bare numbers in the number look's full and compact type.
 */
export function valueTextWidths(texts: ReturnType<typeof valueTexts>) {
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

/** Frames a binder's model for its cell: the cell's name, span and look, mode-guarded gestures, and the texts. */
function frameValue(frame: PartBinding, value: ValueModel) {
  const command = frame.command;
  return merge(value, {
    get label() { return frame.label ?? value.label; },
    get short() { return frame.label ?? value.short; },
    get span() { return frame.span; },
    get look() { return frame.look; },
    get number() { return roundedValue(value.value, value.step); },
    get text() { return value.active ? value.format(value.value) : '—'; },
    get knobNumber() { return value.active ? `${roundedValue(value.value, value.step)}` : '—'; },
    get texts() { return valueTexts(value); },
    onStart: command(value.onStart),
    onInput: command(value.onInput),
    onNumberInput: command(value.onNumberInput),
    onNumberCommit: command(value.onNumberCommit),
    onCommit: command(value.onCommit),
    onCancel: command(value.onCancel),
    onOpen: (anchor: Element) => frame.onPopup(anchor, { kind: 'part', partKind: frame.kind })
  });
}

type BoundNumeric = BoundPropertyPath<NumericPropertyPath>;

/** What a numeric part reads: a bound property, or a symbolic target's static facts while it resolves to nothing. */
type NumericSource = Pick<BoundNumeric, 'read' | 'available' | 'ui' | 'display' | 'begin'>;

function defineColorChannelPart(spec: ColorChannelProjection) {
  return defineValueView(
    { id: spec.id, group: 'color-channels', label: spec.label, property: path.color.value },
    (services) => bindColorChannel(services, spec)
  );
}

/**
 * One numeric binder for all scalar, layer, and brush-setting number parts. Reads UI hints, display conversions and
 * write commands from `properties.bind(path)`; each gesture runs one `begin()` edit, whose commit policy is the
 * property's (see `PropertyEdit`): one undo step per on-release drag, cancel restoring the value at its start. A
 * gesture keeps the target it began on across selection changes, while a typed number that no gesture moved first
 * edits the target current when it is entered.
 */
function bindNumericProperty(services: LegoServices, spec: NumericPartProjection): ValueModel {
  const source = numericSource(services, spec);
  // Another layer's handle hands out its own hints object; equal hints keep a typed number and its bounds in place.
  const hints = createMemo(() => source()?.ui(), { equals: sameHints });
  const active = createMemo(() => source()?.available() ?? false);
  const label = createMemo(() => spec.label ?? hints()?.label ?? spec.id);
  const min = () => hints()?.min ?? 0;
  const max = () => hints()?.max ?? 1;
  type Edit = {
    readonly session: NonNullable<ReturnType<NonNullable<NumericSource['begin']>>>;
    readonly display: NumericSource['display'];
    moved: boolean;
  };
  // Solid stages signal writes until the flush, so a press that starts and slides in one event reads `edit`; the
  // readout follows `shown`, which holds the edit only once it previewed: a press that never moves keeps following the
  // selection, as does a target whose edit a gesture left open.
  let edit: Edit | undefined;
  const [shown, setShown] = createSignal<Edit>();
  const value = createMemo(() => {
    const current = source();
    const open = shown();
    if (!active() || !current) {
      return 0;
    }

    return open ? open.display.toDisplay(open.session.read()) : current.display.toDisplay(current.read());
  });
  const toFraction = (of: number) => numericToFraction(of, min(), max(), hints(), spec.zeroOrigin);
  const levels = createMemo(() =>
    active() ? hints()?.levels?.map((level) => ({ ...level, fraction: toFraction(level.value) })) : undefined
  );

  const saved = createMemo(
    () => {
      const of = hints()?.saved;
      const step = hints()?.step;
      return active() && of !== undefined && roundedValue(of, step) !== roundedValue(value(), step)
        ? { value: of, fraction: toFraction(of) }
        : undefined;
    },
    { equals: (a, b) => a?.value === b?.value && a?.fraction === b?.fraction }
  );

  /** Closes any open edit and begins one on the current target. */
  function begin() {
    edit?.session.cancel();
    const current = source();
    const session = current?.begin?.((command) =>
      services.operators.dispatch(command.id, command.params, { source: 'part' })
    );
    edit = session && { session, display: current!.display, moved: false };
    return edit;
  }

  function preview(display: number) {
    const open = edit ?? begin();
    if (open && active()) {
      if (!open.moved) {
        open.moved = true;
        setShown(open);
      }

      open.session.preview(open.display.fromDisplay(display));
    }
  }

  function close(how: 'commit' | 'cancel') {
    const closing = edit;
    edit = undefined;
    setShown(undefined);
    closing?.session[how]();
  }

  return {
    id: spec.id,
    get label() { return label(); },
    get short() { return spec.short ?? hints()?.short ?? label(); },
    get unit() { return hints()?.unit ?? ''; },
    get active() { return active(); },
    get min() { return min(); },
    get max() { return max(); },
    get step() { return hints()?.step; },
    get levels() { return levels(); },
    get scale() { return hints()?.curve === 'log' ? ('log' as const) : undefined; },
    get value() { return value(); },
    get fraction() { return toFraction(value()); },
    get saved() { return saved(); },
    format(display) {
      const current = source();
      const rounded = roundedValue(display, hints()?.step);
      const text = current ? current.display.format(current.display.fromDisplay(rounded)) : `${rounded}`;
      return hints()?.format ? text : `${text}${unitSuffix(hints()?.unit ?? '')}`;
    },
    onStart: begin,
    onInput: (fraction) => preview(snap(numericFromFraction(fraction, min(), max(), hints()), hints())),
    onNumberInput: preview,
    onNumberCommit(display) {
      if (!edit?.moved) {
        begin();
      }

      preview(display);
      close('commit');
    },
    onCommit: () => close('commit'),
    onCancel: () => close('cancel')
  };
}

/**
 * The source a numeric part reads. A symbolic layer target binds the active layer's or folder's field anew whenever the
 * selection moves; an open edit holds its own session, which reads the owners directly (see `PropertyEdit.read`).
 */
function numericSource(services: LegoServices, spec: NumericPartProjection): () => NumericSource | undefined {
  const target = spec.path;
  if ('kind' in target) {
    const bound = assertWritable(services.properties.bind(target), spec.id);
    return () => bound;
  }

  // Any document change re-reads the active id; only a new id binds a new handle.
  const id = createMemo(() => services.document.state().activeId || undefined);
  return createMemo(() => {
    const current = id();
    return current ? services.properties.bind(path.layer(current)[target.field]) : undefined;
  });
}

/**
 * One color-channel binder for Hue, Saturation, Brightness and Lightness over `path.color.value` via `colorChannel`.
 * Preserves HSV and OKLCH picker intent through black/white and restores both intent and color on drag cancel.
 */
function bindColorChannel(services: LegoServices, spec: ColorChannelProjection): ValueModel {
  const colorProp = services.properties.bind(path.color.value);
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
  /** The gesture in progress: the color it began on, and whether it has written since. */
  let start: { base: Hsv | WheelColor; color: string; written: boolean } | undefined;

  function write(display: number, base?: Hsv | WheelColor) {
    if (start) {
      start.written = true;
    }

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

  return {
    id: spec.id,
    label: spec.label,
    short: spec.short,
    unit: spec.unit,
    active: true,
    min: 0,
    max: spec.max,
    wrap: spec.wrap,
    get value() { return value(); },
    get fraction() { return value() / spec.max; },
    format: (display) => `${roundedValue(display)}${unitSuffix(spec.unit)}`,
    get color() { return colorProp.read(); },
    get track() {
      if (spec.space === 'oklch') {
        return gradient(Array.from({ length: 11 }, (_, index) => projected.compose(index / 10).color));
      }

      const stops = spec.channel === 'h' ? [0, 60, 120, 180, 240, 300, 360] : [0, 1];
      return gradient(stops.map((stop) => projected.compose(stop).color));
    },
    onStart() {
      start = { base: projected.coordinates(), color: colorProp.read(), written: false };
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
      // A tap ends its gesture with a cancel too; it wrote nothing, so there is nothing to restore.
      if (start?.written) {
        setIntent(start.base);
        services.operators.dispatch('color.restore', { color: start.color }, { source: 'part' });
      }

      start = undefined;
    }
  };
}

/** The CSS pixels a stroke takes at least from one end of a value to the other, however short its part is. */
const shortestStroke = 160;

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
  /** The value under a stroke of the pen menu, which slides it from where it is by the part's own length. */
  const strokeValue: StrokeValue = (() => {
    let start: number | undefined;
    const settle = (how: () => void) => {
      if (start !== undefined) {
        start = undefined;
        how();
      }
    };
    // The menu may go while the button is still held; an open edit must not outlive the part.
    onSettled(() => () => settle(props.onCancel));

    return {
      vertical,
      begin() {
        if (!props.active) {
          return false;
        }

        start = props.fraction;
        props.onStart();
        return true;
      },
      move({ x, y }) {
        if (start !== undefined) {
          const along = vertical() ? -y / Math.max(1, height()) : x / Math.max(shortestStroke, width());
          props.onInput(Math.max(0, Math.min(1, start + along)));
        }
      },
      end: () => settle(props.onCommit),
      cancel: () => settle(props.onCancel)
    };
  })();
  return (
    <div
      ref={(part) => {
        setElement(part);
        offerStrokeValue(part, strokeValue);
      }}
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
 * commits once, as one edit. While the preset has another value, a mark on the track shows it: a press at the mark
 * returns to exactly that value, and number entry offers it too. Entry is open only while the part is live: a board in edit mode keeps its parts inert.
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
  /** Whether a knob or slider press is in progress, which an unmount cancels. */
  let pressing = false;
  /** Whether the press in progress began on the value chip, which slides only once it moves as no tap does. */
  let fromChip = false;
  /** The element number entry is anchored to while it is open. */
  const [entry, setEntry] = createSignal<Element>();
  const begin = () => {
    start = props.fraction;
    pressing = true;
    props.onStart();
  };
  /**
   * Ends the press in progress with `settle` (`onCommit` or `onCancel`), which closes the edit `begin` opened. A press
   * ends once: an unmount cancels it before removal fires `lostpointercapture`, which must not cancel it again.
   */
  const finish = (settle: () => void) => {
    if (!pressing) {
      return;
    }

    pressing = false;
    settle();
  };
  onSettled(() => () => {
    if (pressing) {
      finish(props.onCancel);
    }
  });
  const set = (value: number) => props.onInput(Math.max(0, Math.min(1, value)));
  const scrub = pressHandlers({
    start: () => {
      if (!props.active) {
        return false;
      }

      begin();
    },
    move: (press) => set(start + (press.point.x - press.start.x - (press.point.y - press.start.y)) / 300),
    end: () => finish(props.onCommit),
    cancel: () => finish(props.onCancel),
    tap: (press, event) => {
      // A tap edits nothing: it opens the popup slider, and a press held without moving only shows the name tag.
      finish(props.onCancel);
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
      if (fromChip) {
        return;
      }

      if (props.saved && nearMark(press, props.saved.fraction)) {
        props.onNumberInput(props.saved.value);
      } else {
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
    end: () => finish(props.onCommit),
    cancel: () => finish(props.onCancel),
    tap: (press) => {
      finish(props.onCommit);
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

  /** Whether a press means the mark at `fraction`: within a pen's slip of it, less on a short track. */
  function nearMark(press: Press, fraction: number) {
    const rect = press.target.getBoundingClientRect();
    const length = Math.max(1, props.vertical ? rect.height : rect.width);
    return Math.abs(trackFraction(press) - fraction) * length <= Math.min(markReach, length / 12);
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
              aria-valuemin={props.min}
              aria-valuemax={props.max}
              aria-valuenow={props.active ? props.number : undefined}
              aria-valuetext={props.text}
              aria-disabled={props.active ? 'false' : 'true'}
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
            aria-valuemin={props.min}
            aria-valuemax={props.max}
            aria-valuenow={props.active ? props.number : undefined}
            aria-valuetext={props.text}
            aria-disabled={props.active ? 'false' : 'true'}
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
            <Show when={props.saved}>
              {(saved) => (
                <span
                  class={styles.savedMark}
                  data-saved-mark
                  style={{ [props.vertical ? 'bottom' : 'left']: `${saved().fraction * 100}%` }}
                />
              )}
            </Show>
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
                  saved={props.saved && { value: props.saved.value, text: props.format(props.saved.value) }}
                  onCommit={enter}
                  onCancel={() => setEntry(undefined)}
                  keys={(handler) => (keypadKeys = handler)}
                />
              }
            >
              {(levels) => (
                <LevelPicker
                  label={props.label}
                  levels={levels()}
                  value={props.number}
                  saved={props.saved?.value}
                  onChoose={enter}
                  onCancel={() => setEntry(undefined)}
                />
              )}
            </Show>
          </ValueEntryCard>
        )}
      </Show>
    </>
  );
}

/** How near a press comes to the mark of the preset's value, in CSS pixels, to mean it. */
const markReach = 10;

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
  const colorProp = services.properties.bind(path.color.value);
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

/** The texts a value can show, its value, minimum and maximum, as its chip sets them and as bare numbers. */
function valueTexts(value: Pick<ValueModel, 'active' | 'value' | 'min' | 'max' | 'step' | 'format'>) {
  const values = value.active ? [value.value, value.min, value.max] : undefined;
  return {
    chip: values ? values.map((of) => value.format(of)) : ['—'],
    numbers: values ? values.map((of) => `${roundedValue(of, value.step)}`) : ['—']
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

/** Whether two hint sets match key by key, as the hints of one field match on any layer. */
function sameHints(a: PropertyUiHints | undefined, b: PropertyUiHints | undefined) {
  if (a === b) {
    return true;
  }

  const keys = Object.keys(a ?? {}) as (keyof PropertyUiHints)[];
  return !!a && !!b && keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** The named level nearest to `value`, for a value with levels. */
function snap(value: number, hints: PropertyUiHints | undefined) {
  return hints?.levels?.reduce((best, level) => (Math.abs(level.value - value) < Math.abs(best.value - value) ? level : best))
    .value ?? value;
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
