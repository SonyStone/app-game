# Paint Lab

Experimental Paint shells, the component canvas and older mockups, built apart from the production editor (`pnpm --filter @app-game/paint-lab dev`).

## Reaching Paint

Lab uses Paint only through `@app-game/paint/kit`. Lab tests and `vitest.config.ts` may also load `@app-game/paint/kit/testing`, the Vitest adapter that fakes the engine transport. No other import, CSS `@import`, HTML `src`/`href`, glob or hand-built path may point into `apps/paint`. `apps/paint/src/featureBoundary.test.ts` checks every file git tracks here.

The kit lists exactly what Lab uses, and the same test fails on a kit name that no Lab file outside tests uses:

- Need something new from Paint: export it from the fitting module in `apps/paint/src/kit`.
- Stop using a name: remove it from the kit in the same change.
- Names that only the mockups in `legacy/` use live in `apps/paint/src/kit/legacyMockups.ts`. Deleting a mockup shows which names it alone kept in the kit.
- Names that only Lab tests use live in `@app-game/paint/kit/testing`.
