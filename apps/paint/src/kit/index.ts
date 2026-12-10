/**
 * The one surface Paint exposes to Paint Lab (`@app-game/paint/kit`). It lists exactly the host capabilities and UI
 * parts Lab uses, so a Paint refactor that keeps these names keeps Lab working; anything else in Paint stays private.
 * Add a name here only when Lab starts using it, and drop it when Lab stops. Vitest helpers live in
 * `@app-game/paint/kit/testing`.
 *
 * The kit modules only re-export, and Paint's `package.json` `sideEffects` lists every source folder except `src/kit`,
 * so the bundler sees through them: a Lab page loads the parts it imports, not every feature the kit names. Keep
 * declarations with top-level code out of the kit except in a module of their own, like `loadLegoStudio`.
 */
export * from './brushAndColor';
export * from './featureControls';
export * from './session';
export * from './sharedUi';
