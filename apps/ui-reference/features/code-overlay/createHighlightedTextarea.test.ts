import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { countLines, createHighlightedTextarea, mirrorText } from './createHighlightedTextarea';
import { tokenize } from './tokenize';

describe('highlighted textarea', () => {
  it.each([
    ['', 1],
    ['hello', 1],
    ['hello\n', 2],
    ['\n\n', 3],
    ['a\nb\nc', 3],
    ['a\r\nb\r\n', 3]
  ])('counts editable lines in %j', (text, count) => {
    expect(countLines(text)).toBe(count);
  });

  it.each(['', 'hello', 'hello\n', '\n\n'])('adds exactly one mirror-only newline to %j', (text) => {
    expect(mirrorText(text)).toBe(`${text}\n`);
  });

  it('derives the mirror and line numbers without rewriting native input', () => {
    const { editor, value, dispose } = createRoot((dispose) => {
      const [value, setValue] = createSignal('const n = 1;');
      const editor = createHighlightedTextarea({ value, onInput: setValue, highlight: (text) => text });
      return { editor, value, dispose };
    });
    try {
      expect(editor.highlighted()).toBe('const n = 1;\n');
      expect(editor.lineNumbers()).toBe('1');
      const textarea = document.createElement('textarea');
      textarea.value = 'const n = 1;\n';
      editor.textarea.onInput({ currentTarget: textarea } as InputEvent & { currentTarget: HTMLTextAreaElement });
      flush();
      expect(value()).toBe('const n = 1;\n');
      expect(editor.textarea.value).toBe(value());
      expect(editor.highlighted()).toBe('const n = 1;\n\n');
      expect(editor.lineNumbers()).toBe('1\n2');
    } finally {
      dispose();
    }
  });

  it('moves the mirror on both axes and the gutter only vertically', () => {
    createRoot((dispose) => {
      const editor = createHighlightedTextarea({ value: () => '', onInput: () => {}, highlight: (text) => text });
      const mirror = document.createElement('pre');
      const gutter = document.createElement('pre');
      editor.mirror.ref(mirror);
      editor.gutter.ref(gutter);
      editor.syncScroll({ scrollLeft: 105, scrollTop: 38 });
      expect(mirror.style.transform).toBe('translate(-105px, -38px)');
      expect(gutter.style.transform).toBe('translateY(-38px)');
      editor.syncScroll({ scrollLeft: 0, scrollTop: 0 });
      expect(mirror.style.transform).toBe('translate(0px, 0px)');
      expect(gutter.style.transform).toBe('translateY(0px)');
      dispose();
    });
  });

  it('tokenizes safely without losing tabs, markup, escaped quotes or final newlines', () => {
    const text = 'const n = 42;\n\treturn "<b>\\"hi</b>";\n';
    const tokens = tokenize(text);
    expect(tokens.map((token) => token.text).join('')).toBe(text);
    expect(tokens.find((token) => token.text === 'const')?.kind).toBe('keyword');
    expect(tokens.find((token) => token.text === '42')?.kind).toBe('number');
    expect(tokens.find((token) => token.kind === 'string')?.text).toBe('"<b>\\"hi</b>"');
  });
});
