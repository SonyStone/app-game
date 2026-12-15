import { For, createUniqueId } from 'solid-js';
import { WireLabel, WirePage } from '../../src/wire/Wire';
import { createHintGroup } from './createHintGroup';
import styles from './Demo.module.css';

/** Event-driven toolbar hints, with one shared warm-up clock and keyboard descriptions. */
export default function HintDemo() {
  const { shown, warm, on } = createHintGroup<string>({ delay: 400, skipDelay: 0, cooldown: 300 });
  const hintId = createUniqueId();

  return (
    <div class={styles.root}>
      <div class={styles.status} data-part="status" data-hint>
        {warm() ? 'Warm · next hint is instant' : 'Cold · hover waits 400 ms'}
      </div>
      <div class={styles.toolbar} data-part="toolbar" role="group" aria-label="Drawing tools">
        <For each={tools}>
          {(tool) => (
            <div class={styles.control}>
              <button
                type="button"
                data-part={tool.id}
                aria-label={tool.name}
                aria-describedby={shown()?.id === tool.id ? `${hintId}-${tool.id}` : undefined}
                {...on(tool.id)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={tool.path} />
                </svg>
              </button>
              <div
                class={styles.hint}
                data-part="hint"
                id={`${hintId}-${tool.id}`}
                role="tooltip"
                aria-label={`${tool.name}. ${tool.description} Shortcut ${tool.key}.`}
                hidden={shown()?.id !== tool.id}
              >
                <strong>
                  <WireLabel width="55%" /> <kbd>{tool.key}</kbd>
                </strong>
                <WireLabel width="90%" />
              </div>
            </div>
          )}
        </For>
      </div>
      <div class={styles.paper} data-part="away">
        <WirePage lines={3} />
      </div>
      <p class={styles.footer} data-hint>
        Hover to explore. Tab to read.
        <br />
        Press to dismiss.
      </p>
    </div>
  );
}

const tools = [
  {
    id: 'brush',
    name: 'Brush',
    key: 'B',
    description: 'Draw a freehand stroke.',
    path: 'M5 16 15 4l5 4L9 19H4v-4m8-7 5 4'
  },
  {
    id: 'eraser',
    name: 'Eraser',
    key: 'E',
    description: 'Remove painted marks.',
    path: 'm4 14 9-10 7 6-9 10H9l-5-4Zm4-4 7 6M11 20h10'
  },
  { id: 'select', name: 'Select', key: 'V', description: 'Select and move a shape.', path: 'm6 3 13 10-7 1-3 7-3-18Z' },
  {
    id: 'layers',
    name: 'Layers',
    key: 'L',
    description: 'Inspect stacked artwork.',
    path: 'm3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 18l9 5 9-5'
  }
];
