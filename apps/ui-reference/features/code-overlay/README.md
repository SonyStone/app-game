# Highlighted text area

A transparent native textarea sits above a highlighted copy of its text. The browser still owns editing, the caret and selection. This is useful for a small code field that needs colours and line numbers without a full editor engine.

## Interactions

Click, tap or use a pen to place the caret, then type normally. Selection, copy, paste, undo and IME composition use the textarea's native behavior. Tab moves focus out of the field. Existing tab characters display at two spaces.

Long lines scroll horizontally rather than wrapping. The highlighted copy follows both scroll axes immediately; line numbers follow only vertical scrolling. The scripted demonstration inserts a line, scrolls sideways, then scrolls down.

## How to build it

`createHighlightedTextarea({ value, onInput, highlight })` accepts a reactive value accessor, an input callback and a highlighting function. It returns `highlighted` and `lineNumbers` accessors, textarea props, mirror and gutter bindings, and `syncScroll` for explicit scrolling. Spread the bindings onto elements you declare in JSX. Give the textarea an accessible label.

The extraction comes from `apps/solid-svg-editor/src/features/code-editor/CodeEditor.tsx`. It keeps the source's immediate transform synchronization and extra mirror newline. It replaces SVG-specific HTML highlighting with `tokenize.ts`, a tiny generic keyword, quoted-string and number tokenizer. The demo renders safe text nodes with grey token colours. This tokenizer illustrates the overlay technique, not a complete language grammar.

The shared metrics class fixes font, size, weight, line height, letter spacing, padding, tab size and white space on all three layers. Token styles change colour only. The mirror sits at the viewport origin and ignores pointer input. Its extra newline is layout-only; the authoritative value and line numbers never include it.

The story system has no text-entry command or native editing defaults. Demo-only handlers translate untrusted printable key events into `setRangeText` plus an input event, and untrusted wheel events into scroll offsets. Trusted input takes the browser's normal path. A shared `type(text)` story command would remove the keyboard bridge.

## Accessibility

Only the labelled textarea participates in editing and the accessibility tree. Both decorative pre elements have `aria-hidden="true"`; line numbers are not announced as duplicate content. A visible outline marks keyboard focus, and Tab keeps its normal navigation behavior. The caret stays dark despite the textarea's transparent text, and selection has a visible grey background.

Previews keep the editable code, highlighting and line numbers. The filename bar is removed and the editor fills the available height; typing guidance stays on the feature page.
