---
name: solid-primitives
description: 'Choose and use Solid Primitives (@solid-primitives/*), including packages the project has not installed. Use in SolidJS code before writing or keeping custom event listeners, observers, dragging or gestures, keyboard or focus handling, popover positioning and dismissal, persistence, timers, debounce, animation, media, workers, sockets, virtual lists, or reactive collections, and when writing a reusable reactive utility.'
---

# Solid Primitives

The [catalogue](references/catalogue.md) lists every `@solid-primitives/*` package that supports Solid 2, by purpose and exported name. It finds candidates; a README explains behavior; the installed types and runtime decide what the API is.

1. **Check Solid first.** Read the matching section of `solid-js/CHEATSHEET.md` in `node_modules`. Loading and cancelling requests is an async `createMemo` with `onCleanup`; resettable state is `createSignal(fn)` or `createStore(fn, seed)`; structured or derived collections are `createStore` and `createProjection`; repeated slots are `<Repeat>`. Some packages still carry Solid 1 equivalents of these.
2. **Search the catalogue** for the behavior that remains, with several alternatives at once: `grep -iE 'drag|pointer|pan|resize' references/catalogue.md`. Include packages the project does not have. Read matching rows, not the whole file.
3. **Read the README of each serious candidate** for its variants, reactive inputs, timing, cleanup, and server behavior.
   - Installed: `node_modules/@solid-primitives/<package>/README.md`, resolved from the package you are editing. In a workspace it may live in that package's own `node_modules`.
   - Not installed: `https://unpkg.com/@solid-primitives/<package>@<version>/README.md`; omit `@<version>` for the latest. Catalogue versions come from the repository and may not be published yet. `npm view … readme` is empty for some packages.
4. **Add a missing package** once `npm view @solid-primitives/<package>@<version> peerDependencies` accepts the project's Solid version. Use the project's package manager and leave Solid at its version. When the latest release rejects a Solid 2 prerelease, pick an older one from `npm view @solid-primitives/<package> versions`, read the README of that version, and check that the other `@solid-primitives/*` packages it pulls in accept that prerelease too.
5. **Take signatures from the installed types in `dist/`** and translate README examples to Solid 2. Some still show `onMount` or a one-argument `createEffect`; the `<Ref>` example in `refs` needs a signal created with `{ ownedWrite: true }`, or it throws on unmount. Pass an element target as a signal set by `ref={setEl}`: README examples with a plain `let` ref silently miss an element mounted later, and with `event-listener` before 3.0.2 never attach, including in packages built on it, such as `pointer`.
6. **Reuse or compose.** When no single primitive replaces a helper, check whether several cover its separate responsibilities. Before writing or keeping custom machinery, name the required behavior that the closest candidates and their composition cannot provide.

Prefixes: `makeX` sets up once and gives imperative control, `createX` follows reactive inputs, `useX` shares one instance or reads a context.

When writing a reusable primitive or changing a reactive API, read [authoring rules](references/authoring.md).
