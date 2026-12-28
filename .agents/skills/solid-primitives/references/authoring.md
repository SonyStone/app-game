# Authoring reactive utilities

- Give each utility one purpose; compose existing primitives and keep application policy in callers.
- Use `makeX` for imperative setup and control, `createX` for reactive inputs and output.
- Return accessors and named commands, so callers can destructure the result. Return an object with getters or a store only when callers keep it whole.
- Preserve per-key tracking. Check `map`, `set`, `collections`, `trigger`, and `utils` before rebuilding it.
- Register cleanup, and provide a disposer for use without an owner. Cancellation followed by disposal must be safe. Detach the old target before attaching its replacement; accept an absent target.
- Create schedulers once per lifetime and keep their cancellation; cancelling does not flush. `createRAF` starts stopped: call `start()`.
- Callbacks and async continuations run without the owner that created them; capture what they need during setup.
- Guard browser globals during module evaluation and setup, and define the value returned on the server.
- Document defaults, timing, and cleanup that types cannot express.
- Verify updates, target replacement, cancellation, disposal, and scheduler edges; verify hydration when output depends on browser state.
