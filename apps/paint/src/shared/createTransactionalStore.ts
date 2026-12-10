import { createStore, snapshot, untrack, type Store, type StoreOptions } from 'solid-js';

/**
 * A Solid store with synchronous same-turn transactions and untracked peeks.
 *
 * Reactive readers subscribe fine-grained through `state`. Imperative commands mutate through `transact` and read the
 * latest staged state through `peek`, seeing every write staged earlier in the same turn without forcing a `flush()`.
 * All mutations within a turn land together on Solid's next microtask flush.
 *
 * Constraints:
 * - Store plain objects, arrays, and primitives only — never `Map`, `Set`, or other built-in mutable collections.
 * - Never call `transact` from a component body, `createMemo`, or `createEffect` compute function (Solid rejects
 *   reactive writes inside owned scopes in development).
 * - Treat the value passed to `peek` as read-only: `snapshot` shares unmodified subtrees copy-on-write, so mutating it
 *   can corrupt store state.
 */
export function createTransactionalStore<T extends object>(
  initial: NoFunction<T>,
  options?: StoreOptions
): TransactionalStore<T> {
  const [state, setState] = createStore<T>(initial, options);

  function transact<R>(fn: (draft: T) => R): R {
    let result!: R;
    setState((draft) => {
      result = untrack(() => fn(draft));
    });
    return result;
  }

  function peek<R>(fn: (current: Readonly<T>) => R): R {
    return untrack(() => fn(snapshot(state)));
  }

  return { state, transact, peek };
}

/** Return shape of {@link createTransactionalStore}. */
export type TransactionalStore<T extends object> = {
  /** Reactive read-only Solid store proxy; read inside tracking scopes (JSX, memos, effect compute functions). */
  readonly state: Store<T>;
  /**
   * Mutates the store through a writable Solid draft and returns `fn`'s value without replacing the store root. Reads
   * on `draft` see all writes staged earlier in the same turn. Never forces `flush()`.
   */
  transact: <R>(fn: (draft: T) => R) => R;
  /**
   * Reads a snapshot of the latest staged state without subscribing or flushing, including writes to keys never read
   * in a tracking scope.
   */
  peek: <R>(fn: (current: Readonly<T>) => R) => R;
};

// Mirrors createStore's value overload, which excludes functions because a function selects the derived store form.
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
type NoFunction<T> = T extends Function ? never : T;
