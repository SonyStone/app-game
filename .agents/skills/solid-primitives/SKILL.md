---
name: solid-primitives
description: "Use when implementing features, fixing bugs, or refactoring SolidJS code. Choose Solid Primitives from a searchable catalogue that also covers packages not installed yet, read the matching README, then compose suitable APIs into the solution."
---

# Solid Primitives

The [catalogue](references/catalogue.md) lists every `@solid-primitives/*` package that supports Solid 2, by purpose and exported name. It finds candidates; the README of the exact version you use defines the contract.

1. Search [references/catalogue.md](references/catalogue.md) by the required behavior or API name, including packages the project does not have. Read the matching rows or category, not the whole file. Broaden the search when names do not match the behavior.
2. Read the README of each serious candidate: API variants, reactive inputs, timing, cleanup, and SSR behavior relevant to the task.
   - Installed: `node_modules/@solid-primitives/<package>/README.md`, resolved from the package you are editing. In a workspace it may live in that package's own `node_modules`.
   - Not installed: `https://unpkg.com/@solid-primitives/<package>/README.md` for the latest release, or `<package>@<version>` for a specific one. `npm view <package> readme` is empty for some of them.
3. Verify exports against the installed types, because some READMEs still describe removed APIs. Check that peer dependencies accept the project's Solid version, then add the package with the project's package manager without upgrading Solid.
4. Reuse or compose suitable APIs for the behavior that remains necessary. When no single primitive replaces a helper, check whether several primitives can cover its separate responsibilities. Before writing or retaining custom machinery, identify the required behavior that the closest candidates or their composition cannot provide.

Prefer a built-in Solid 2 API where it covers the need, such as `<Repeat>`, `createSignal(fn)`, or an async `createMemo`; some packages still carry equivalents from Solid 1.

## Authoring

When writing utilities or changing reactive APIs:

- Give each utility one purpose; compose existing primitives and keep application policy in callers. Use `makeX` for imperative setup/control and `createX` for reactive inputs/output. The `event-listener` README shows both forms side by side.
- Choose values, accessors, and callbacks explicitly. Read accessors inside tracking computations; return accessors/getters and named commands. Derive state instead of synchronizing duplicate signals.
- Preserve per-key tracking. Check `map`, `set`, `collections`, `trigger`, and `utils` before rebuilding it.
- Define ownership and cancellation. Register cleanup; provide disposers for ownerless use. Cancellation followed by disposal must be safe. Detach old targets before attaching replacements; handle absent targets.
- Create schedulers once per lifetime. Retain cancellation; cancellation does not imply flushing. `createRAF` runs until stopped or disposed.
- Follow the installed Solid version's effect/cleanup semantics. Callbacks and async continuations do not automatically retain owners. Guard browser globals during module evaluation and setup; define SSR fallback values.
- Document inputs, defaults, timing, and cleanup. Verify updates, target replacement, cancellation/disposal, and scheduler edges; hydration when output depends on browser state.
