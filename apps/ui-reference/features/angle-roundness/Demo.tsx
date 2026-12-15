import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createPaperRenderer, dabStroke } from '../../src/gpu/paper/paper';

import { createAngleRoundness } from './createAngleRoundness';
import styles from './Demo.module.css';

/** Fixed minimum-size gizmo beside live numeric values and a matching brush impression. */
export default function Demo() {
  let control!: HTMLDivElement;
  const [preview, setPreview] = createSignal<HTMLDivElement>();
  const previewSize = createElementSize(preview);
  const { angle, roundness, angleHandle, roundnessHandle } = createAngleRoundness({
    geometry: () => {
      const rect = control.getBoundingClientRect();
      return { x: rect.left + 80, y: rect.top + 80, radius: 48 };
    }
  });
  const radians = () => (angle() * Math.PI) / 180;
  const minorRadius = () => (48 * roundness()) / 100;
  const handleRadius = () => Math.max(16, minorRadius());
  const handlePosition = (sign: number) => ({
    left: `${80 + sign * handleRadius() * Math.sin(radians())}px`,
    top: `${80 + sign * handleRadius() * Math.cos(radians())}px`
  });

  return (
    <div class={styles.root}>
      <div class={styles.panel}>
        <div
          ref={(element) => {
            control = element;
          }}
          class={styles.control}
          data-part="gizmo"
        >
          <svg viewBox="0 0 160 160" aria-hidden="true">
            <circle cx="80" cy="80" r="68" class={styles.guide} />
            <g transform={`rotate(${-angle()} 80 80)`}>
              <ellipse data-part="ellipse" cx="80" cy="80" rx="48" ry={minorRadius()} />
              <path d="M80 80 H148 M140 75 L148 80 L140 85" />
              <path class={styles.guide} d={`M80 ${80 - handleRadius()} V${80 + handleRadius()}`} />
            </g>
            <circle cx="80" cy="80" r="2" />
          </svg>
          <button
            type="button"
            class={styles.handle}
            {...roundnessHandle}
            data-part="roundness-top"
            style={handlePosition(-1)}
          >
            <i />
          </button>
          <button
            type="button"
            class={styles.handle}
            {...roundnessHandle}
            data-part="roundness-bottom"
            style={handlePosition(1)}
          >
            <i />
          </button>
          <button
            type="button"
            class={[styles.handle, styles.arrow]}
            {...angleHandle}
            data-part="angle-handle"
            style={{ left: `${80 + 68 * Math.cos(radians())}px`, top: `${80 - 68 * Math.sin(radians())}px` }}
          >
            <i />
          </button>
        </div>
        <div class={styles.values} data-part="readouts">
          <span data-hint>
            Angle <output>{angle()}°</output>
          </span>
          <span data-hint>
            Roundness <output>{roundness()}%</output>
          </span>
          <div ref={setPreview} class={styles.preview} data-part="brush-preview" aria-label="Brush tip preview">
            <GpuView
              class={styles.paint}
              renderer={createPaperRenderer}
              state={() => ({
                width: previewSize.width || 120,
                height: previewSize.height || 180,
                dabs: [
                  ...dabStroke(
                    [{ x: (previewSize.width || 120) / 2, y: 40 }],
                    68,
                    [0.17, 0.27, 0.32],
                    0.85,
                    -radians(),
                    roundness() / 100
                  ),
                  ...dabStroke(
                    Array.from({ length: 61 }, (_, i) => ({
                      x: 10 + (i / 60) * ((previewSize.width || 120) - 20),
                      y: 125 + Math.sin(i / 13) * 18
                    })),
                    32,
                    [0.17, 0.27, 0.32],
                    0.38,
                    -radians(),
                    roundness() / 100
                  )
                ]
              })}
            />
          </div>
        </div>
      </div>
      <p data-hint class={styles.hint}>
        Drag arrow to rotate · dots to flatten
        <br />
        Arrows ±1 · Shift ±10 · Esc cancels
      </p>
    </div>
  );
}
