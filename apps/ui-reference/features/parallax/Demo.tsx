import { createVisibilityObserver } from '@solid-primitives/intersection-observer';
import { createSignal, For } from 'solid-js';
import { WirePage } from '../../src/wire/Wire';
import { createParallaxScene } from './createParallaxScene';
import styles from './Demo.module.css';

/** Three planes share one pointer and gyro source; depth alone changes their displacement. */
export default function ParallaxDemo() {
  const [frame, setFrame] = createSignal<HTMLDivElement>();
  const planes = [0.2, 0.5, 1].map((depth) => {
    const [element, setElement] = createSignal<HTMLDivElement>();
    return { depth, ref: setElement, visible: createVisibilityObserver(element, { initialValue: false }) };
  });
  const { offset, gyro, gyroMessage, reduced, toggleGyro } = createParallaxScene(frame, () =>
    planes.some((plane) => plane.visible())
  );

  return (
    <div class={styles.root} data-part="root">
      <div
        class={styles.scene}
        ref={setFrame}
        data-part="scene"
        role="img"
        aria-label="Three decorative planes moving at different depths"
      >
        <div class={styles.cross} aria-hidden="true" />
        <For each={planes}>
          {(plane, index) => (
            <div
              class={styles.plane}
              ref={plane.ref}
              data-part="plane"
              aria-hidden="true"
              style={{
                '--plane': index(),
                transform: `translate3d(${(offset().x * plane.depth).toFixed(2)}px, ${(offset().y * plane.depth).toFixed(2)}px, 0)`
              }}
            >
              <WirePage lines={2} />
            </div>
          )}
        </For>
      </div>
      <div class={styles.footer} data-part="hint" data-hint>
        <span>{reduced() ? 'Reduced motion: planes stay still' : 'Move across the frame'}</span>
        <button data-part="gyro" aria-pressed={gyro() ? 'true' : 'false'} disabled={reduced()} onClick={toggleGyro}>
          {gyroMessage()}
        </button>
      </div>
    </div>
  );
}
