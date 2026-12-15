import { createSignal, For, onSettled } from 'solid-js';
import { createScrubber } from './createScrubber';
import styles from './Demo.module.css';

/** A simulated video player with discontinuous buffering and frame-accurate seeking. */
export default function Demo() {
  const frames = 121;
  const [current, setCurrent] = createSignal(24);
  const [playing, setPlaying] = createSignal(false);
  const { track, fraction, buffered, scrubbing } = createScrubber({
    frames: () => frames,
    current,
    loaded: () => [
      [0, 37],
      [49, 77],
      [94, 120]
    ],
    onScrubStart: () => {
      const resume = playing();
      setPlaying(false);
      return () => setPlaying(resume);
    },
    onSeek: setCurrent
  });

  onSettled(() => {
    const timer = window.setInterval(() => {
      if (playing()) {
        setCurrent((frame) => (frame + 1) % frames);
      }
    }, 100);
    return () => window.clearInterval(timer);
  });

  return (
    <div class={styles.root}>
      <div class={styles.player}>
        <div class={styles.video} data-part="video">
          <i
            class={styles.subject}
            aria-hidden="true"
            style={{
              left: `${15 + (current() / 120) * 70}%`,
              transform: `translate(-50%, -50%) rotate(${current() * 3}deg)`
            }}
          />
          <strong data-hint>Frame {String(current()).padStart(3, '0')}</strong>
          <span data-hint>{scrubbing() ? 'Scrubbing · paused' : playing() ? 'Playing' : 'Paused'}</span>
        </div>
        <div class={styles.controls}>
          <button
            data-part="play"
            aria-label={playing() ? 'Pause' : 'Play'}
            aria-pressed={playing() ? 'true' : 'false'}
            onClick={() => setPlaying((value) => !value)}
          >
            {playing() ? 'Ⅱ' : '▶'}
          </button>
          <span data-hint>{current()} / 120</span>
        </div>
        <div {...track} class={styles.track} data-part="track" aria-label="Video frame">
          <div class={styles.rail} />
          <For each={buffered()}>
            {(range) => (
              <i
                class={styles.buffer}
                data-part="buffer"
                style={{ left: `${range.left * 100}%`, width: `${range.width * 100}%` }}
              />
            )}
          </For>
          <div class={styles.playhead} data-part="playhead" style={{ left: `${fraction() * 100}%` }}>
            <i />
          </div>
        </div>
        <div class={styles.ruler} data-part="ruler">
          <span>0</span>
          <span>60</span>
          <span>120</span>
        </div>
        <p data-hint>
          Drag to scrub · Tap to seek
          <br />← → one frame · Shift ×10
        </p>
      </div>
    </div>
  );
}
