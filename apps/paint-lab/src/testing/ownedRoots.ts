import { createMemo, createRoot } from 'solid-js';

const roots: (() => void)[] = [];

/** Runs `create` in a root that {@link disposeRoots} ends, as a component would create its state. */
export function inRoot<T>(create: () => T): T {
  return createRoot((dispose) => {
    roots.push(dispose);

    return create();
  });
}

/**
 * A memo of `read` in a root of its own: what a subscriber sees. It holds the published value, which moves only when
 * `flush()` lands the writes staged in the turn, while `read` called directly in a command sees them at once.
 */
export function published<T>(read: () => T): () => T {
  return inRoot(() => createMemo(read));
}

/** Ends every root made by {@link inRoot} and {@link published}; call it from `afterEach`. */
export function disposeRoots() {
  roots.splice(0).forEach((dispose) => dispose());
}
