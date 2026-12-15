import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Highlighted text area',
  summary: 'Edit native text over a highlighted mirror that follows both scroll axes and keeps line numbers aligned.',
  aliases: [
    { name: 'Textarea mirror', where: 'CSS overlay technique' },
    { name: 'Syntax-highlighted textarea', where: 'Web code inputs' },
    { name: 'Lightweight code editor', where: 'Small embedded editors' },
    { name: 'react-simple-code-editor technique', where: 'React ecosystem' },
    { name: 'Editable code block', where: 'Documentation and playgrounds' }
  ],
  misnomers: [
    'text box with code colours',
    'transparent input over coloured code',
    'textarea with line numbers',
    'поле ввода с подсветкой кода',
    'прозрачный текст поверх подсветки',
    'редактор с номерами строк'
  ],
  tags: ['workspace', 'value-input', 'overlay', 'input:mouse', 'input:touch', 'input:pen', 'input:keyboard'],
  parts: [
    { part: 'editor', name: 'Editor box', role: 'Clips the decorative layers beside the editable viewport.' },
    { part: 'input', name: 'Native textarea', role: 'Owns focus, caret, selection, editing and scrolling.' },
    {
      part: 'mirror',
      name: 'Highlighted mirror',
      role: 'Paints tokens behind transparent input text; hidden from assistive technology.'
    },
    { part: 'gutter', name: 'Line numbers', role: 'Follows vertical scrolling but stays fixed horizontally.' },
    {
      part: 'hint',
      name: 'Input hint',
      role: 'Invites normal typing and horizontal scrolling. Shown on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'mirror',
      when: 'scroll',
      property: 'transform',
      change: 'Negative textarea scrollLeft and scrollTop in pixels',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'gutter',
      when: 'scroll',
      property: 'transform',
      change: 'Negative textarea scrollTop only',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Share exact text metrics.',
      why: 'Font, weight, spacing, padding, tab size and wrapping must agree or the caret drifts away from the highlighted letters.'
    },
    {
      rule: 'Append a layout-only newline to the mirror.',
      why: 'A pre does not give its final empty line height. Never append this extra character to the actual editable value or line count.'
    },
    {
      rule: 'Keep editing native.',
      why: 'Rebuilding the textarea, normalizing every input or intercepting composition breaks selection, undo and IME.'
    },
    {
      rule: 'Translate both layers immediately.',
      why: 'The mirror follows both axes; the gutter follows only the vertical axis. Animated transitions would make the text lag behind its caret.'
    },
    {
      rule: 'Render token text safely.',
      why: 'Typed markup must remain literal text. This demo uses text nodes instead of inserting highlighted HTML.'
    }
  ],
  related: [
    {
      slug: 'scrub-number',
      relation: 'Another compact editor input that preserves native text entry when an exact value is needed.'
    }
  ],
  sources: [{ label: 'SVG editor overlay', href: '/solid-svg-editor', author: 'this workspace' }],
  implementations: [
    { label: 'Headless textarea mirror', path: 'apps/ui-reference/features/code-overlay/createHighlightedTextarea.ts' },
    { label: 'Original SVG code editor', path: 'apps/solid-svg-editor/src/features/code-editor/CodeEditor.tsx' }
  ],
  story: async (play) => {
    await play.frame('Native textarea above a highlighted copy; line numbers stay in the gutter.');
    await play.click({ part: 'input', x: 0.95, y: 0.16 });
    await play.type('\nconst n = 42;');
    await play.frame('Typing adds a line: keywords and numbers receive grey highlighting.');
    await play.wheel(0, { deltaX: 140, steps: 12 });
    await play.wait(150);
    await play.frame('Scroll right: the long line and its mirror move together; the gutter stays put.');
    await play.wheel(90, { steps: 12 });
    await play.wait(150);
    await play.frame('Scroll down: highlighted text and line numbers share the same vertical offset.');
    await play.wheel(-90, { deltaX: -140, steps: 12 });
    await play.wait(300);
  }
});
