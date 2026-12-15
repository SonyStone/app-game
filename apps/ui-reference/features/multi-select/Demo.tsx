import { createSignal, For, Show } from 'solid-js';
import { WireLabel } from '../../src/wire/Wire';
import { createFileSelection } from './createFileSelection';
import styles from './Demo.module.css';

/** A three-column file grid with rectangular selection and a folder accepting a captured drag cohort. */
export default function MultiSelectDemo() {
  const [files, setFiles] = createSignal(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);
  const [moved, setMoved] = createSignal(0);
  let root: HTMLDivElement | undefined;
  let folder: HTMLButtonElement | undefined;
  const grid = createFileSelection({
    items: files,
    folder: () => folder,
    onMove: (keys) => {
      setFiles((previous) => previous.filter((key) => !keys.includes(key)));
      setMoved((count) => count + keys.length);
    }
  });
  const reset = () => {
    grid.sensor.cancel();
    grid.selection.clear();
    grid.setMode('set');
    setFiles(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);
    setMoved(0);
  };

  return (
    <div
      class={styles.root}
      ref={(element) => {
        root = element;
      }}
    >
      <div class={styles.toolbar}>
        <button
          data-part="select-mode"
          aria-label="Select mode"
          aria-pressed={grid.mode() === 'toggle' ? 'true' : 'false'}
          onClick={() => grid.setMode(grid.mode() === 'toggle' ? 'set' : 'toggle')}
        >
          <span aria-hidden="true">☑</span>
        </button>
        <button
          data-part="range-mode"
          aria-label="Range mode"
          aria-pressed={grid.mode() === 'range' ? 'true' : 'false'}
          onClick={() => grid.setMode(grid.mode() === 'range' ? 'set' : 'range')}
        >
          <span aria-hidden="true">↔</span>
        </button>
        <button data-hint data-part="reset" onClick={reset}>
          Reset
        </button>
      </div>
      <div class={styles.grid} data-part="grid" role="group" aria-label="Files, three columns">
        <For each={files()}>
          {(key) => (
            <button
              class={styles.tile}
              data-part={`file-${key}`}
              aria-label={`File ${key}`}
              aria-pressed={grid.selection.isSelected(key) ? 'true' : 'false'}
              data-anchor={grid.selection.anchor() === key ? '' : undefined}
              data-dragged={grid.dragged().includes(key) ? '' : undefined}
              onPointerDown={(event) => grid.onPointerDown(key, event)}
              onClick={(event) => {
                if (event.detail === 0) {
                  grid.select(key, event);
                }
              }}
            >
              <span class={styles.paper} aria-hidden="true">
                <WireLabel width="65%" />
                <WireLabel width="45%" />
              </span>
              <span>{key}</span>
            </button>
          )}
        </For>
      </div>
      <button
        ref={(element) => {
          folder = element;
        }}
        data-part="folder"
        class={styles.folder}
        data-over={grid.overFolder() ? '' : undefined}
        onClick={grid.moveSelected}
        aria-label="Move selected files to folder"
      >
        <span aria-hidden="true">▱ ↓ {moved()}</span>
      </button>
      <p data-hint class={styles.status} role="status" data-part="status">
        {grid.selection.selected().length} selected · {moved()} moved
      </p>
      <Show when={grid.sensor.isDragging() && grid.dragged().length > 0}>
        <div
          data-part="ghost"
          class={styles.ghost}
          aria-hidden="true"
          style={{
            transform: `translate(${Math.max(4, Math.min((grid.sensor.position()?.x ?? 0) - (root?.getBoundingClientRect().left ?? 0) + 12, (root?.clientWidth ?? 100) - 100))}px, ${Math.max(4, (grid.sensor.position()?.y ?? 0) - (root?.getBoundingClientRect().top ?? 0) - 65)}px)`
          }}
        >
          {grid.dragged()[0]}
          <Show when={grid.dragged().length > 1}>
            <span>+{grid.dragged().length - 1}</span>
          </Show>
        </div>
      </Show>
    </div>
  );
}
