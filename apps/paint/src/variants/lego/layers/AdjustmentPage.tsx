import { newAdjustmentSettings, straightCurve, type AdjustmentSettings } from '@app-game/paint-core/adjustments';
import { createEffect, createSignal, For, Show, untrack } from 'solid-js';
import { createPressFollower } from './createPressFollower';
import styles from './LayersStrip.module.css';
import { LegoSlider } from './LegoSlider';
import { addTonePoint, moveTonePoint, removeTonePoint, toneLevels, type TonePoints } from './toneCurve';

/**
 * The settings of one adjustment layer. While a point or slider moves, `onPreview` gets the settings under the
 * pointer; `onCommit` gets the final ones once, on release, so that a drag is one undo step. A drag that ends where it
 * began, or is cancelled, takes its preview back with `onPreview(undefined)` and commits nothing.
 */
export function AdjustmentPage(props: {
  settings: AdjustmentSettings;
  onPreview: (settings: AdjustmentSettings | undefined) => void;
  onCommit: (settings: AdjustmentSettings) => void;
}) {
  /** Settings being dragged, or committed and not yet in the drawing's state. */
  const [draft, setDraft] = createSignal<AdjustmentSettings>();
  const shown = () => draft() ?? props.settings;
  // The state caught up with the last commit, or an undo replaced it.
  createEffect(
    () => props.settings,
    () => {
      setDraft(undefined);
    }
  );

  const input = (settings: AdjustmentSettings) => {
    setDraft(settings);
    props.onPreview(settings);
  };
  const cancel = () => {
    setDraft(undefined);
    props.onPreview(undefined);
  };
  const commit = (settings: AdjustmentSettings) => {
    if (JSON.stringify(settings) === JSON.stringify(untrack(() => props.settings))) {
      cancel();
      return;
    }

    setDraft(settings);
    props.onCommit(settings);
  };

  const curves = () => asKind(shown(), 'curves');
  const colors = () => asKind(shown(), 'hueSaturation');
  return (
    <>
      <Show when={curves()}>
        {(settings) => <Curves settings={settings()} onInput={input} onChange={commit} onCancel={cancel} />}
      </Show>
      <Show when={colors()}>
        {(settings) => <HueSaturation settings={settings()} onInput={input} onChange={commit} onCancel={cancel} />}
      </Show>
    </>
  );
}

type Of<Kind extends AdjustmentSettings['kind']> = Extract<AdjustmentSettings, { kind: Kind }>;

function asKind<Kind extends AdjustmentSettings['kind']>(settings: AdjustmentSettings, kind: Kind) {
  return settings.kind === kind ? (settings as Of<Kind>) : undefined;
}

type EditorProps<Kind extends AdjustmentSettings['kind']> = {
  settings: Of<Kind>;
  onInput: (settings: Of<Kind>) => void;
  onChange: (settings: Of<Kind>) => void;
  onCancel: () => void;
};

const channels = [
  { label: 'RGB', name: 'All channels', color: 'var(--lego-ink)' },
  { label: 'R', name: 'Red', color: '#ff6b5e' },
  { label: 'G', name: 'Green', color: '#4fc46a' },
  { label: 'B', name: 'Blue', color: '#5b9bff' }
] as const;

/** One tone curve at a time, with the channel it belongs to chosen above it; a dot marks channels that are changed. */
function Curves(props: EditorProps<'curves'>) {
  const [channel, setChannel] = createSignal(0);
  const withPoints = (points: TonePoints): Of<'curves'> => ({
    ...props.settings,
    curves: props.settings.curves.map((curve, index) =>
      index === channel() ? points : curve
    ) as Of<'curves'>['curves']
  });
  const changed = (index: number) => JSON.stringify(props.settings.curves[index]) !== JSON.stringify(straightCurve());

  return (
    <>
      <div class={styles.fusedRowFour} role="group" aria-label="Channel">
        <For each={channels}>
          {(entry, index) => (
            <button
              type="button"
              class={styles.fusedBtn}
              aria-label={entry.name}
              aria-pressed={channel() === index() ? 'true' : 'false'}
              data-changed={changed(index()) ? '' : undefined}
              onClick={() => setChannel(index())}
            >
              {entry.label}
            </button>
          )}
        </For>
      </div>
      <ToneCurve
        points={props.settings.curves[channel()]!}
        color={channels[channel()]!.color}
        onInput={(points) => props.onInput(withPoints(points))}
        onChange={(points) => props.onChange(withPoints(points))}
        onCancel={props.onCancel}
      />
    </>
  );
}

/** How near a point, in levels, a press takes it rather than adding another; about a fingertip on the 236 px graph. */
const reach = 22;

/** How far off the graph, in levels, a point is dragged to remove it. */
const removal = 28;

/**
 * A tone curve on a graph of input across and output up. A press takes the nearest point, or adds one there; a point
 * dragged off the graph goes, and so does one tapped twice. The arrow keys move a focused point by one level, ten with
 * Shift, and Delete removes it. The ends move but stay.
 */
function ToneCurve(props: {
  points: TonePoints;
  color: string;
  onInput: (points: TonePoints) => void;
  onChange: (points: TonePoints) => void;
  onCancel: () => void;
}) {
  let graph!: SVGSVGElement;
  const [active, setActive] = createSignal<number>();
  const followPress = createPressFollower();
  let lastTap: { index: number; time: number } | undefined;

  const at = (event: PointerEvent): [number, number] => {
    const { left, top, width, height } = graph.getBoundingClientRect();
    return [((event.clientX - left) / (width || 1)) * 255, 255 - ((event.clientY - top) / (height || 1)) * 255];
  };
  const outside = ([input, output]: readonly [number, number]) =>
    input < -removal || input > 255 + removal || output < -removal || output > 255 + removal;
  const path = () =>
    toneLevels(props.points)
      .map((output, input) => `${input ? 'L' : 'M'}${input} ${(255 - output).toFixed(1)}`)
      .join('');

  const press = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const start = at(event);
    // The drag works on the points as it found them: the state may follow a step behind.
    let points = props.points;
    const { onInput, onChange, onCancel } = props;
    const distance = ([input, output]: readonly [number, number]) => Math.hypot(input - start[0], output - start[1]);
    let index = points.reduce((best, point, next) => (distance(point) < distance(points[best]!) ? next : best), 0);
    if (distance(points[index]!) > reach) {
      const added = addTonePoint(points, start);
      if (!added) {
        return;
      }

      ({ points, index } = added);
      lastTap = undefined;
      onInput(points);
    } else if (lastTap?.index === index && event.timeStamp - lastTap.time < 350) {
      lastTap = undefined;
      onChange(removeTonePoint(points, index));
      return;
    } else {
      lastTap = { index, time: event.timeStamp };
    }

    setActive(index);
    // A point keeps its place under the pointer rather than jumping to it.
    const hold = [points[index]![0] - start[0], points[index]![1] - start[1]] as const;
    let latest = points;
    const stop = followPress({
      move(move) {
        if (move.pointerId !== event.pointerId) {
          return;
        }

        const place = at(move);
        latest = outside(place)
          ? removeTonePoint(points, index)
          : moveTonePoint(points, index, [place[0] + hold[0], place[1] + hold[1]]);
        if (Math.hypot(place[0] - start[0], place[1] - start[1]) > 6) {
          lastTap = undefined;
        }

        onInput(latest);
      },
      end(end) {
        if (end.pointerId !== event.pointerId) {
          return;
        }

        stop();
        if (end.type === 'pointerup') {
          onChange(latest);
        } else {
          onCancel();
        }
      }
    });
  };

  const key = (event: KeyboardEvent, index: number) => {
    const step = event.shiftKey ? 10 : 1;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowDown: [0, -step],
      ArrowUp: [0, step]
    };
    const move = moves[event.key];
    const [input, output] = props.points[index]!;
    if (move) {
      props.onChange(moveTonePoint(props.points, index, [input + move[0], output + move[1]]));
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      props.onChange(removeTonePoint(props.points, index));
    } else {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div class={styles.toneCurve}>
      <svg ref={graph} viewBox="0 0 255 255" role="group" aria-label="Tone curve" onPointerDown={press}>
        <path class={styles.toneGrid} d="M64 0V255M128 0V255M191 0V255M0 64H255M0 128H255M0 191H255M0 255L255 0" />
        <path class={styles.toneLine} d={path()} style={{ stroke: props.color }} />
        <For each={props.points} keyed={false}>
          {(point, index) => (
            <circle
              cx={point()[0]}
              cy={255 - point()[1]}
              r="5"
              tabindex={0}
              role="button"
              aria-label={`Point ${point()[0]} to ${point()[1]}`}
              data-active={active() === index ? '' : undefined}
              onFocus={() => setActive(index)}
              onKeyDown={(event) => key(event, index)}
            />
          )}
        </For>
      </svg>
    </div>
  );
}

/** Hue, Saturation and Lightness, which shift the colors, or with Colorize replace them with shades of one hue. */
function HueSaturation(props: EditorProps<'hueSaturation'>) {
  const field = () => (props.settings.colorize ? 'colorized' : 'master');
  const with_ = (index: number, value: number): Of<'hueSaturation'> => ({
    ...props.settings,
    [field()]: props.settings[field()].map((old, at) => (at === index ? value : old))
  });
  const sliders = () =>
    props.settings.colorize
      ? ([
          ['Hue', 0, 360, '°'],
          ['Saturation', 0, 100, '%'],
          ['Lightness', -100, 100, '%']
        ] as const)
      : ([
          ['Hue', -180, 180, '°'],
          ['Saturation', -100, 100, '%'],
          ['Lightness', -100, 100, '%']
        ] as const);

  return (
    <>
      <For each={sliders()} keyed={false}>
        {(slider, index) => (
          <LegoSlider
            label={slider()[0]}
            min={slider()[1]}
            max={slider()[2]}
            unit={slider()[3]}
            value={props.settings[field()][index]!}
            onInput={(value) => props.onInput(with_(index, value))}
            onCancel={props.onCancel}
            onChange={(value) => props.onChange(with_(index, value))}
          />
        )}
      </For>
      <button
        type="button"
        class={styles.lightToggleTile}
        aria-pressed={props.settings.colorize ? 'true' : 'false'}
        onClick={() => props.onChange({ ...props.settings, colorize: !props.settings.colorize })}
      >
        Colorize
      </button>
    </>
  );
}

/** `settings` as a new adjustment of its kind has them, changing nothing. */
export function resetSettings(settings: AdjustmentSettings): AdjustmentSettings {
  return newAdjustmentSettings(settings.kind);
}
