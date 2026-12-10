import {
  createMemo,
  createRoot,
  createStore,
  getObserver,
  getOwner,
  mapArray,
  snapshot,
  untrack,
  type Store,
  type StoreOptions
} from 'solid-js';

/**
 * A Solid store with synchronous same-turn transactions and untracked peeks.
 *
 * Reactive readers subscribe fine-grained through `state`. Imperative commands mutate through `transact` and read the
 * latest staged state through `peek`, seeing every write staged earlier in the same turn without forcing a `flush()`.
 * All mutations within a turn land together on Solid's next microtask flush.
 *
 * Guarantees:
 * - Every reader that tracks `state` (memo, effect, JSX) sees the same published value for a top-level key until the
 *   flush, however early or late in the turn it was created. Solid 2.0.0-rc.13 lets the first tracking reader of a key
 *   nothing tracks yet create its node from the staged value (a torn memo, a render effect running twice, a reader
 *   created mid-turn seeing a value written and reverted in the same turn), and re-arms that quirk whenever a key's
 *   last subscriber is disposed. The store therefore anchors every top-level key with its own memo for its lifetime
 *   (under the creating owner, or a detached root when created without one). A key added during a turn has no anchor
 *   until the flush, so its first reader sees the staged value.
 * - The anchor covers top-level keys only. Nested keys of a non-shallow store keep the first-reader quirk, so store
 *   immutable values with `{ shallow: true }` and replace them whole.
 *
 * Constraints:
 * - Store plain objects, arrays, and primitives only — never `Map`, `Set`, or other built-in mutable collections.
 * - Never call `transact` from a component body, `createMemo`, or `createEffect` compute function (Solid rejects
 *   reactive writes inside owned scopes in development).
 * - Treat the value passed to `peek` as read-only: its nested values are the store's own (raw for shallow stores,
 *   copy-on-write snapshots otherwise), so mutating them can corrupt store state. The root itself is always a copy.
 */
export function createTransactionalStore<T extends object>(
  initial: NoFunction<T>,
  options?: StoreOptions
): TransactionalStore<T> {
  const shallow = Boolean(options?.shallow);
  const [state, setState] = createStore<T>(cloneInitial(initial, shallow) as NoFunction<T>, options);

  anchorTopLevelKeys(state);

  function transact<R>(fn: (draft: T) => R): R {
    let result!: R;
    setState((draft) => {
      result = untrack(() => fn(draft));
    });
    return result;
  }

  function peek<R>(fn: (current: Readonly<T>) => R): R {
    return untrack(() => fn(readStaged()));
  }

  function read<R>(fn: (current: Readonly<T>) => R): R {
    return getObserver() ? fn(state) : peek(fn);
  }

  /**
   * Returns the staged state. Outside owned scopes a no-write draft read copies only the root's own keys, so the cost
   * does not grow with nested data. Solid rejects draft access in owned scopes, and a non-shallow store with object
   * values would hand out writable nested drafts; both use the O(store size) `snapshot` instead.
   */
  function readStaged(): Readonly<T> {
    if (getOwner() === null) {
      let root: T | undefined;
      setState((draft) => {
        root = copyRoot(draft, shallow);
      });

      if (root !== undefined) {
        return root;
      }
    }

    return snapshot(state);
  }

  return { state, transact, peek, read };
}

/** Return shape of {@link createTransactionalStore}. */
export type TransactionalStore<T extends object> = {
  /**
   * Reactive read-only Solid store proxy; read inside tracking scopes (JSX, memos, effect compute functions). Reads
   * the published value of every top-level key.
   */
  readonly state: Store<T>;
  /**
   * Mutates the store through a writable Solid draft and returns `fn`'s value without replacing the store root. Reads
   * on `draft` see all writes staged earlier in the same turn. Never forces `flush()`. Return primitives or plain values
   * the caller owns: returning `draft.x` of a non-shallow store hands out a writable draft proxy.
   */
  transact: <R>(fn: (draft: T) => R) => R;
  /**
   * Reads the latest staged state without subscribing or flushing, including writes to keys never read in a tracking
   * scope. Outside owned scopes the cost is O(top-level keys) for shallow stores and for non-shallow stores holding
   * only primitives; inside owned scopes (effect callbacks, `onMount`, `createRoot`) and for non-shallow stores with
   * object values it falls back to a `snapshot` costing O(store size). Keep non-shallow stores read from pointer
   * paths small, or make them shallow.
   */
  peek: <R>(fn: (current: Readonly<T>) => R) => R;
  /**
   * Reads through `state` inside a tracking scope (subscribing; the published value) and through {@link peek}
   * elsewhere (untracked; the latest staged value), so one accessor serves both JSX and same-turn command code.
   */
  read: <R>(fn: (current: Readonly<T>) => R) => R;
};

/**
 * Keeps a tracking node alive for every top-level key of `state`, so no reader ever creates one from a staged value.
 * One memo follows the key set and owns one value memo per key. A write re-runs only the written key's memo (about half
 * a microsecond, independent of the key count); only adding or deleting a key diffs the key list.
 */
function anchorTopLevelKeys(state: object): void {
  const anchor = () => {
    const anchors = mapArray(
      () => Object.keys(state),
      (key) => createMemo(() => (state as Record<string, unknown>)[key])
    );
    createMemo(anchors);
  };

  if (getOwner() === null) {
    createRoot(anchor);
  } else {
    anchor();
  }
}

/**
 * Copies the root's own enumerable keys from a draft, or returns `undefined` when a nested value would be a writable
 * draft proxy (non-shallow stores only). Shallow stores hold raw values, which the caller must not mutate.
 */
function copyRoot<T extends object>(draft: T, shallow: boolean): T | undefined {
  const copy = copyOwnKeys(draft);

  if (!shallow && Object.values(copy).some((value) => value !== null && typeof value === 'object')) {
    return undefined;
  }

  return copy;
}

/** Copies a draft root's own enumerable keys into a fresh array or object, keeping a null prototype. */
function copyOwnKeys<T extends object>(draft: T): T {
  if (Array.isArray(draft)) {
    return [...draft] as T;
  }

  return (Object.getPrototypeOf(draft) === null ? Object.assign(Object.create(null), draft) : { ...draft }) as T;
}

/** Clones `initial` so draft writes never mutate a shared default object owned by the caller. */
function cloneInitial<T extends object>(initial: T, shallow: boolean): T {
  if (shallow) {
    return (Array.isArray(initial) ? [...initial] : { ...initial }) as T;
  }

  return clonePlain(initial);
}

function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(clonePlain) as T;
  }

  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const copy: Record<PropertyKey, unknown> = prototype === null ? Object.create(null) : {};
      for (const key of Object.keys(value)) {
        copy[key] = clonePlain((value as Record<PropertyKey, unknown>)[key]);
      }

      return copy as T;
    }
  }

  return value;
}

// Mirrors createStore's value overload, which excludes functions because a function selects the derived store form.
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
type NoFunction<T> = T extends Function ? never : T;
