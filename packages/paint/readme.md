# Paint experiments

Legacy drawing experiments used by the web playground, published within the
workspace as `@app-game/paint-examples`. The `/paint` routes load the LEGO
editor and experimental variants through `@app-game/paint-lab/variants` and
`@app-game/paint`.

The maintained drawing application lives in [apps/paint](../../apps/paint/README.md).

## Original experiment notes

To implement such app we need:

- WebGL wrapper - to simplify work with WebGL
- OffscreenCanvas - to do all heavy lifting (rendering and brush logic) in a separate thread
- Brush Engine - to handle brush logic (drawing, smoothing, interpolation, etc)
