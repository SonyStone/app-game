# Command palette

The editor has no decorative window bar. Its launcher is a search icon and its query has no placeholder. Previews keep typed queries and command rows, and hide execution feedback and keyboard instructions.

A command palette turns action names into a searchable menu. Open it, type what you want, then run the best match or move to another result. Editors call related file search interfaces quick open. An omnibar can combine commands, files and navigation; this example searches actions only.

## Interactions

Click or tap the search icon to open. With focus inside the example app, Cmd+K or Ctrl+K opens it and focuses the query. Typing filters immediately.

Arrow Up and Arrow Down wrap through the results. Enter in the query runs the selected command and closes the palette. Click, touch or pen activation runs a result directly. Escape, the close button or a press on the scrim dismisses without executing anything. Keyboard opening and real pointer opening restore focus to the launcher on dismissal. An empty result list has no active command.

An empty query retains catalog order. Substrings beat scattered letters, matches at word starts get a bonus, and keyword matches count less than title matches. Every query word must match somewhere in the title or keywords. If nothing matches all words, the ranker falls back to matching some words, as the source does for misheard speech. This means “new nonsense” can still offer New layer. Equal scores preserve catalog order. Highlighting marks matching title letters only; a synonym found in keywords need not underline anything in the title.

### Type-ahead variant

Paint's `createTypeAhead.ts` connects ordinary shortcuts to a context strip near the pointer. B still chooses the brush, but also offers brush sizes, brushes and colours. Space after B enters contextual search; B followed by 12 sets brush size. A letter immediately after a fresh shortcut can turn the keys into a word. For example, `bi` takes back B's tool change and searches for Bigger.

This variant snapshots tools, brushes, colours, camera and optional caller-owned state before the first shortcut runs. Escape invokes that snapshot's restore callback and closes the strip. Clicking elsewhere or waiting five seconds outside the strip closes it while keeping the changes. This is a scoped restoration contract, not a promise to undo every possible document edit. Repeatable actions tapped in the offer can keep the strip open; running a search result closes it and briefly reports the outcome. The small demo uses the regular palette so Escape has one clear meaning.

## How to build it

`createCommandPalette.ts` owns open state, the query, ranked results, match offsets and the selected index. Supply an accessor for commands with unique IDs, titles, optional keywords and synchronous run callbacks. Query or catalog replacement derives a fresh first selection. Arrow movement wraps, and running a missing result is a no-op. Execution closes the palette before calling the action; thrown errors propagate. A real application should wrap asynchronous actions and publish their pending or failure state separately.

`fuzzy.ts` preserves Paint's scoring, stable ordering and partial-word fallback. `matchIndices` adds sorted UTF-16 offsets using the same substring-first, greedy-subsequence algorithm. Split titles with `split('')` when rendering these offsets. This matcher lowercases English command names; it does not implement locale-aware search, Unicode normalization or typo correction.

`Demo.tsx` owns focus, unique combobox IDs and DOM events. Its window shortcut listener uses the existing event-listener primitive for cleanup and handles trusted events originating inside this instance. Scripted keys stay on the root instead of opening every preview. Effects focus a newly opened input and scroll the active row into view. No timers or document state are needed. The 120 ms opening animation fades and moves the panel four pixels; reduced-motion preferences disable it.

The extraction omits Paint's parser, intents, dynamic drawing catalog, chip sections, voice input, recent actions, Tab completion and repeatable tap behavior. Those need application-specific contracts and remain linked in the implementation list.

## Accessibility

The search input is a labelled combobox controlling a uniquely identified listbox. `aria-activedescendant` points to the selected option while DOM focus stays in the input; each option exposes its selected state. Result buttons remain outside the Tab order but support direct pointer activation. The close button is keyboard reachable. The execution status is a polite live announcement. Composition events cannot execute a command.

This is a non-modal dialog scoped to the example app. The covered editor controls are inert while it is open, and keyboard users can Tab through the palette controls or leave the example. A production page-wide modal should additionally contain focus, make the rest of the page inert and restore the original invoker. Preserve visible focus indicators and use a real labelled input so mobile keyboards, dictation and assistive technology can enter text.
