import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '@app-game/paint-core/brush';
import type { PressureCurve } from '@app-game/paint-core/pressureCurve';
import { rubsPaint } from '@app-game/paint-core/preview/prepare';
import type { PreviewConfiguration, PreviewVariant } from '@app-game/paint-core/preview/protocol';
import { createEffect, createSignal, onSettled, runWithOwner, Show, untrack, useContext } from 'solid-js';
import { PreviewAttachment } from './previewAttachment';

/** Replays the shared tablet sample through Paint's real preset engine at its current size and saved color. */
export function StrokePreview(props: {
  settings: Partial<Brush>;
  height: number;
  /** Sample gesture framing: full S-curve (`stroke`), compact single arc (`short`), or centered single imprint (`dab`). */
  variant?: PreviewVariant;
  /** Fallback stroke color when the preset does not save its own. */
  color?: string;
  /** Sample background; defaults to the shared preview's dark grey. */
  background?: string;
  /** When supplied, overrides the preset's saved color. Other callers keep saved-color precedence. */
  colorOverride?: string;
  /** The pen's pressure curve, which the sample's pressures go through as a calibrated pen's do; none by default. */
  pressureCurve?: PressureCurve;
  class?: string;
  /** The sample's look is passing, as one in the current paint color: its image is not kept on the device. */
  passing?: boolean;
  /**
   * The CSS width the sample is drawn for, stretched to the box's: the samples of a list then stay as they are while its
   * room changes. The box's own width by default.
   */
  rasterWidth?: number;
  /** Loads all referenced tip, texture and dual resources, only for a visible sample that was never drawn before. */
  resources?: () => Promise<readonly BrushResource[]>;
}) {
  const attach = useContext(PreviewAttachment);
  const [warning, setWarning] = createSignal('');
  let canvas!: HTMLCanvasElement;
  let refresh = () => {};
  // What the sample shows, compared by value: a new but equal brush, as a preset shown as drawn, draws nothing again.
  createEffect(
    () => [
      JSON.stringify(props.settings),
      props.height,
      props.rasterWidth,
      props.variant,
      props.color,
      props.colorOverride,
      props.background,
      props.resources,
      JSON.stringify(props.pressureCurve)
    ],
    (next, previous) => {
      if (!previous || next.some((value, index) => value !== previous[index])) {
        refresh();
      }
    }
  );
  onSettled(() => {
    const connection = attach(canvas);
    const status = new MutationObserver(() => setWarning(canvas.dataset.previewReason ?? ''));
    status.observe(canvas, { attributes: true, attributeFilter: ['data-preview-reason'] });
    let visible = false;
    // An imperative snapshot, called by browser observers and by effects: no owner is at hand for a conditional prop.
    refresh = () => runWithOwner(null, () => untrack(draw));
    const draw = () => {
      const cssWidth = props.rasterWidth ?? Math.max(1, canvas.clientWidth);
      const brush: Partial<Brush> = JSON.parse(JSON.stringify(props.settings));
      const dpr = Math.min(2, devicePixelRatio || 1, 2048 / cssWidth, 512 / props.height);
      const sample: PreviewConfiguration = {
        kind: 'brush',
        brush: {
          color: props.color ?? '#ffffff',
          ...brush,
          ...(props.colorOverride === undefined ? {} : { color: props.colorOverride })
        },
        width: Math.max(1, Math.round(cssWidth * dpr)),
        height: Math.max(1, Math.round(props.height * dpr)),
        dpr,
        background: props.background ?? '#333333',
        ...(props.variant && { variant: props.variant }),
        ...(props.pressureCurve && { pressureCurve: props.pressureCurve }),
        // Rubbed over and over, these take longest: the other samples of a list come first.
        ...(rubsPaint(brush) && { priority: -1 }),
        thumbnail: props.passing ? 'session' : true
      };
      if (visible) {
        const load = props.resources;
        connection.update(sample, async () => (await load?.()) ?? []);
      } else {
        // Measured but not yet seen: one at hand is there in the first frame of its list.
        connection.show?.(sample);
      }
    };

    const resize = new ResizeObserver(refresh);
    resize.observe(canvas);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      if (visible) {
        refresh();
      } else {
        connection.pause();
      }
    });
    intersection.observe(canvas);
    return () => {
      status.disconnect();
      resize.disconnect();
      intersection.disconnect();
      connection.dispose();
    };
  });
  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <canvas
        ref={canvas}
        class={props.class}
        style={{ display: 'block', width: '100%', height: `${props.height}px` }}
        aria-hidden="true"
        data-preview-state="waiting"
      />
      <Show when={warning()}>
        <span role="status" style={{ position: 'absolute', inset: '0', 'font-size': '10px' }}>
          {warning()}
        </span>
      </Show>
    </div>
  );
}
