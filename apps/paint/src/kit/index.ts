/**
 * The one surface Paint exposes to Paint Lab (`@app-game/paint/kit`). It lists exactly the host capabilities and UI
 * parts Lab uses, so a Paint refactor that keeps these names keeps Lab working; anything else in Paint stays private.
 * Add a name here only when Lab starts using it, and drop it when Lab stops; `featureBoundary.test.ts` fails on a
 * name no Lab file uses. Names only Lab's legacy mockups use live in `legacyMockups.ts`, and names only Lab tests use
 * live in `@app-game/paint/kit/testing` with the Vitest helpers.
 *
 * The kit modules only re-export, and Paint's `package.json` `sideEffects` lists every source folder except `src/kit`,
 * so the bundler sees through them: a Lab page loads the parts it imports, not every feature the kit names. Keep
 * declarations with top-level code out of the kit except in a module of their own, like `loadLegoStudio`.
 */
export * from './brushAndColor';
export * from './featureControls';
export * from './legacyMockups';
export * from './session';
export * from './sharedUi';
