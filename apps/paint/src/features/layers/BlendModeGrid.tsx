import type { GroupBlendMode } from '@app-game/paint-core/document';
import { createEffect, For, onSettled, untrack } from 'solid-js';
import styles from './BlendModeGrid.module.css';
import { blendPreview, blendPreviewSize } from './blendPreview';
import type { BlendPicture, createBlendPictures } from './createBlendPictures';

/**
 * Every blend mode as a picture over its name, three in a row, so that all of them are in sight at once: the drawing
 * itself with the layer in that mode, from `pictures`, or, without them and where the modes make no difference to the
 * layer, what the mode does to a stroke over a lit ball (`blendPreview`). The picture touches the sides and the top
 * of its tile; the current mode has a ring and is scrolled into view. The arrow keys, Home and End move the focus. The
 * host colors it through the `--blend-grid-*` properties of the style sheet.
 */
export function BlendModeGrid(props: {
  modes: readonly { id: string; label: string; description?: string }[];
  selected: string;
  /** Whether the document blends in linear light, which the samples show. */
  linear: boolean;
  /** Starts keeping pictures of the drawing: called once, under the grid's owner. Samples without them. */
  pictures?: () => ReturnType<typeof createBlendPictures> | undefined;
  /** The list's accessible name. */
  label: string;
  onSelect: (id: GroupBlendMode) => void;
}) {
  let grid!: HTMLDivElement;
  const pictures = untrack(() => props.pictures)?.();
  // Chrome's returns a promise, which is no cleanup.
  onSettled(() => {
    grid.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  });

  return (
    <div
      ref={grid}
      class={styles.grid}
      role="listbox"
      aria-label={props.label}
      style={{ '--blend-grid-columns': columns }}
      onKeyDown={(event) => {
        const tiles = [...grid.querySelectorAll<HTMLElement>('[role="option"]')];
        const current = tiles.indexOf(document.activeElement as HTMLElement);
        const next = {
          ArrowLeft: current - 1,
          ArrowRight: current + 1,
          ArrowUp: current - columns,
          ArrowDown: current + columns,
          Home: 0,
          End: tiles.length - 1
        }[event.key];
        if (next !== undefined && current >= 0) {
          event.preventDefault();
          tiles[next]?.focus();
        }
      }}
    >
      <For each={props.modes}>
        {(mode) => (
          <button
            type="button"
            class={styles.mode}
            role="option"
            data-item={mode.id}
            aria-selected={props.selected === mode.id ? 'true' : 'false'}
            title={mode.description}
            onClick={() => props.onSelect(mode.id as GroupBlendMode)}
          >
            <BlendPreview mode={mode.id as GroupBlendMode} linear={props.linear} pictures={pictures} />
            <span>{mode.label}</span>
          </button>
        )}
      </For>
    </div>
  );
}

/**
 * One mode's picture, from `pictures` or as a sample; see `BlendModeGrid`. Blank while the first pictures are on their
 * way. The sample of Pass Through is Normal's.
 */
export function BlendPreview(props: {
  mode: GroupBlendMode;
  linear: boolean;
  pictures?: ReturnType<typeof createBlendPictures>;
}) {
  let canvas!: HTMLCanvasElement;
  createEffect(
    () => {
      const drawn = props.pictures ? props.pictures() : 'alike';
      return drawn === 'alike' ? sample(props.mode, props.linear) : drawn?.get(props.mode);
    },
    (picture) => {
      const context = picture && canvas.getContext('2d');
      if (!context) {
        return;
      }

      canvas.width = picture.width;
      canvas.height = picture.height;
      const image = context.createImageData(picture.width, picture.height);
      image.data.set(picture.pixels);
      context.putImageData(image, 0, 0);
    }
  );

  return <canvas ref={canvas} width={blendPreviewSize.width} height={blendPreviewSize.height} aria-hidden="true" />;
}

function sample(mode: GroupBlendMode, linear: boolean): Omit<BlendPicture, 'mode'> {
  return { ...blendPreviewSize, pixels: blendPreview(mode === 'pass-through' ? 'normal' : mode, linear) };
}

/** Tiles in a row. */
const columns = 3;
