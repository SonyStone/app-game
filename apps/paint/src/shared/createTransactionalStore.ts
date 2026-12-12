import {
  createStore,
  getObserver,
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
 * Solid 2 keeps reactive reads on the published version until flush, even for newly subscribed keys.
 * Commands need staged reads in owned scopes too, where opening a setter just to read would be illegal.
 * Keep the draft snapshot from the last write and use the live draft during nested commands.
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

  let staged = snapshot(state);
  let active: T | undefined;

  function transact<R>(fn: (draft: T) => R): R {
    let result!: R;
    setState((draft) => {
      const parent = active;
      active = draft;
      try {
        result = untrack(() => fn(draft));
      } finally {
        active = parent;
        if (!parent) {
          staged = snapshot(draft);
        }
      }
    });
    return result;
  }

  function peek<R>(fn: (current: Readonly<T>) => R): R {
    return untrack(() => fn(copyOwnKeys(active ? snapshot(active) : staged)));
  }

  function read<R>(fn: (current: Readonly<T>) => R): R {
    return getObserver() ? fn(state) : peek(fn);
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
   * scope. Each peek copies only the root outside transactions. Nested values must be treated as immutable.
   */
  peek: <R>(fn: (current: Readonly<T>) => R) => R;
  /**
   * Reads through `state` inside a tracking scope (subscribing; the published value) and through {@link peek}
   * elsewhere (untracked; the latest staged value), so one accessor serves both JSX and same-turn command code.
   */
  read: <R>(fn: (current: Readonly<T>) => R) => R;
};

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
