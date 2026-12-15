import { createMemo } from 'solid-js';

/**
 * Controlled native textarea with a decorative highlighted mirror. Create under a Solid owner.
 * `highlight` receives the value plus one layout-only newline and must preserve every character's geometry.
 * Bind `textarea` to the input and `mirror` / `gutter` to hidden pre elements. Match their typography,
 * padding and tab size, disable wrapping, and clip the two decorative layers in separate containers.
 * No key interception or value rewriting: selection, undo and composition belong to the browser.
 */
export function createHighlightedTextarea<T>(options: {
  /** Reactive source, normally a signal accessor. */
  value: () => string;
  /** Receives native input, including provisional IME text; store it without normalizing it. */
  onInput: (value: string) => void;
  /** Produces safe renderable output; do not insert unescaped input as HTML. */
  highlight: (text: string) => T;
}) {
  let mirrorElement: HTMLElement | undefined;
  let gutterElement: HTMLElement | undefined;
  const highlighted = createMemo(() => options.highlight(mirrorText(options.value())));
  const lineNumbers = createMemo(() =>
    Array.from({ length: countLines(options.value()) }, (_, index) => index + 1).join('\n')
  );
  const syncScroll = (textarea: Pick<HTMLTextAreaElement, 'scrollLeft' | 'scrollTop'>) => {
    mirrorElement?.style.setProperty('transform', `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`);
    gutterElement?.style.setProperty('transform', `translateY(${-textarea.scrollTop}px)`);
  };

  return {
    highlighted,
    lineNumbers,
    syncScroll,
    textarea: {
      get value() {
        return options.value();
      },
      wrap: 'off',
      spellcheck: false,
      onInput: (event: InputEvent & { currentTarget: HTMLTextAreaElement }) =>
        options.onInput(event.currentTarget.value),
      onScroll: (event: Event & { currentTarget: HTMLTextAreaElement }) => syncScroll(event.currentTarget)
    },
    mirror: {
      ref: (element: HTMLElement) => (mirrorElement = element),
      'aria-hidden': 'true'
    },
    gutter: {
      ref: (element: HTMLElement) => (gutterElement = element),
      'aria-hidden': 'true'
    }
  } as const;
}

/** Empty text still has one editable line; a final newline starts another. */
export function countLines(value: string) {
  return value.split('\n').length;
}

/** A pre drops its final empty line; an extra newline preserves the textarea's last line height. */
export function mirrorText(value: string) {
  return `${value}\n`;
}
