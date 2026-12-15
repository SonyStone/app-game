import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, For, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { createPressTilt } from './createPressTilt';
import { createSlideshow } from './createSlideshow';
import styles from './Demo.module.css';

/** Compact Start-style grid with independent live previews and positional press feedback. */
export default function LiveTileDemo() {
  const media = typeof window === 'undefined' ? undefined : window.matchMedia('(prefers-reduced-motion: reduce)');
  const [reduced, setReduced] = createSignal(media?.matches ?? false);
  const [selected, setSelected] = createSignal('Press a corner or the centre');
  createEventListener(media, 'change', () => setReduced(media?.matches ?? false));

  return (
    <div class={styles.root}>
      <div class={styles.grid} data-part="grid">
        <For each={tiles}>
          {(tile) => <Tile tile={tile} reduced={reduced()} activate={() => setSelected(`${tile.label} selected`)} />}
        </For>
      </div>
      <output data-hint class={styles.hint} aria-live="polite">
        {selected()}
      </output>
    </div>
  );
}

function Tile(props: { tile: (typeof tiles)[number]; reduced: boolean; activate: () => void }) {
  const { press, release, pressed, rotationX, rotationY, scale } = createPressTilt();
  const { slides, periodMs } = createSlideshow(
    () => (props.tile.kind === 'live' ? 3 : 1),
    () => props.reduced
  );

  return (
    <button
      type="button"
      class={[styles.tile, styles[props.tile.size]]}
      data-part={props.tile.part}
      data-pressed={pressed() ? 'true' : 'false'}
      data-period={periodMs}
      aria-label={props.tile.kind === 'folder' ? 'Folder, 4 pages' : props.tile.label}
      style={{
        transform: `perspective(600px) rotateX(${props.reduced ? 0 : rotationX()}deg) rotateY(${props.reduced ? 0 : rotationY()}deg) scale(${scale()})`
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }

        const rect = event.currentTarget.getBoundingClientRect();
        press((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height, event.pointerId);
      }}
      onPointerUp={(event) => release(event.pointerId)}
      onPointerCancel={(event) => release(event.pointerId)}
      onPointerLeave={(event) => release(event.pointerId)}
      onBlur={() => release()}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          press();
        }
      }}
      onKeyUp={() => release(-1)}
      onClick={props.activate}
    >
      <Show
        when={props.tile.kind === 'live'}
        fallback={
          <Show when={props.tile.kind === 'folder'} fallback={<span class={styles.glyph} aria-hidden="true" />}>
            <span class={styles.folder} data-part="folder-face" aria-hidden="true">
              <For each={[0, 1, 2, 3]}>
                {() => (
                  <span>
                    <WireLabel width="60%" />
                  </span>
                )}
              </For>
            </span>
          </Show>
        }
      >
        <span class={styles.slides} data-part="slides" aria-hidden="true">
          <For each={[0, 1, 2]}>
            {(index) => (
              <span
                class={[
                  styles.slide,
                  {
                    [styles.current]: slides().current === index,
                    [styles.arriving]: slides().current === index && slides().previous !== undefined,
                    [styles.leaving]: slides().previous === index
                  }
                ]}
              >
                <span
                  class={styles.shape}
                  style={{ 'border-radius': index === 1 ? '50%' : '0', rotate: index === 2 ? '45deg' : '0deg' }}
                />
                <WireLabel width={`${45 + index * 15}%`} />
              </span>
            )}
          </For>
        </span>
      </Show>
      <span class={[styles.label, { [styles.frosted]: props.tile.kind === 'folder' }]} data-part="label">
        <WireLabel width="2em" />
        <Show when={props.tile.kind === 'folder'}>
          <span data-part="count" aria-label="4 pages">
            <WireLabel width="0.6em" />
          </span>
        </Show>
      </span>
    </button>
  );
}

const tiles = [
  { part: 'corner-tile', label: '1×1', size: 'small', kind: 'plain' },
  { part: 'wide-tile', label: '2×1', size: 'wide', kind: 'plain' },
  { part: 'small-tile', label: '1×1', size: 'small', kind: 'plain' },
  { part: 'live-tile', label: 'Live', size: 'large', kind: 'live' },
  { part: 'folder-tile', label: 'Folder', size: 'large', kind: 'folder' }
] as const;
