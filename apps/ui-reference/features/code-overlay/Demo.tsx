import { For, createSignal } from 'solid-js';
import { createHighlightedTextarea } from './createHighlightedTextarea';
import styles from './Demo.module.css';
import { tokenize } from './tokenize';

/** Native editing above a grey highlighted mirror, with synchronized two-axis scrolling. */
export default function Demo() {
  const [value, setValue] = createSignal(initialCode);
  const { highlighted, lineNumbers, textarea, mirror, gutter } = createHighlightedTextarea({
    value,
    onInput: setValue,
    highlight: tokenize
  });

  return (
    <div class={styles.root}>
      <div class={styles.editor} data-part="editor">
        <div class={styles.gutterClip}>
          <pre {...gutter} class={styles.metrics} data-part="gutter">
            {lineNumbers()}
          </pre>
        </div>
        <div class={styles.viewport}>
          <pre {...mirror} class={[styles.metrics, styles.mirror]} data-part="mirror">
            <For each={highlighted()}>{(token) => <span data-token={token.kind}>{token.text}</span>}</For>
          </pre>
          <textarea
            {...textarea}
            class={[styles.metrics, styles.input]}
            data-part="input"
            aria-label="Example code"
            autocapitalize="off"
            autocomplete="off"
          />
        </div>
      </div>
      <p class={styles.hint} data-part="hint" data-hint>
        Type normally · Scroll sideways →
      </p>
    </div>
  );
}

const initialCode = `const title = "Hello";
const width = 240;
function greet(name) {
  return title + ", " + name + "! This long line continues past the edge of the editor, while the highlight follows the text.";
}

const message = greet("world");
const ready = true;

function measure(text) {
  const padding = 12;
  const letters = text.length;
  return letters + padding;
}

const measured = measure(message);
const count = 3;
const visible = true;
`;
