// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createEffect, createMemo, createRoot, createSignal, createStore, flush, latest, snapshot } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTransactionalStore } from './createTransactionalStore';

const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('Solid 2 browser/dev staged-write semantics (pinned)', () => {
  it('defers signal writes from event handlers until flush; latest() still reads pre-flush, updater sees staged', () => {
    let count!: () => number;
    let setCount!: (next: number | ((prev: number) => number)) => number;
    let doubled!: () => number;
    const observed: number[] = [];

    createRoot((dispose) => {
      disposers.push(dispose);
      [count, setCount] = createSignal(1);
      doubled = createMemo(() => count() * 2);
      createEffect(
        () => count(),
        (value) => {
          observed.push(value);
        }
      );
    });
    flush();
    expect(observed).toEqual([1]);

    // Outside createRoot (event-handler context): writes are staged until flush.
    setCount(2);
    expect(count()).toBe(1);
    expect(latest(count)).toBe(1);
    expect(latest(() => count())).toBe(1);
    expect(latest(doubled)).toBe(2);

    // The setter updater always receives the staged value and composes in the same turn.
    const next = setCount((previous) => previous + 3);
    expect(next).toBe(5);
    expect(count()).toBe(1);

    flush();
    expect(count()).toBe(5);
    expect(doubled()).toBe(10);
    expect(observed).toEqual([1, 5]);
  });

  it('defers untracked signal writes too: latest() returns pre-flush outside an owned scope', () => {
    let value!: () => number;
    let setValue!: (next: number | ((prev: number) => number)) => number;

    createRoot((dispose) => {
      disposers.push(dispose);
      [value, setValue] = createSignal(10);
    });

    setValue(20);
    expect(value()).toBe(10);
    expect(latest(value)).toBe(10);
    expect(latest(() => value())).toBe(10);

    let staged = -1;
    setValue((previous) => {
      staged = previous;
      return previous;
    });
    expect(staged).toBe(20);

    flush();
    expect(value()).toBe(20);
  });

  it('defers store reads and latest() on untracked keys, while setStore drafts and snapshot() see staged writes', () => {
    let store!: { a: number; b: number };
    let setStore!: (fn: (draft: { a: number; b: number }) => void) => void;

    createRoot((dispose) => {
      disposers.push(dispose);
      [store, setStore] = createStore({ a: 1, b: 2 });
    });

    setStore((draft) => {
      draft.a = 10;
    });

    // Neither `a` nor `b` was ever read in a tracking scope.
    expect(store.a).toBe(1);
    expect(latest(() => store.a)).toBe(1);

    // Both a subsequent setter draft and snapshot() see the staged write immediately.
    let sawInDraft = -1;
    setStore((draft) => {
      sawInDraft = draft.a;
      draft.b = draft.a + 5;
    });
    expect(sawInDraft).toBe(10);
    expect(snapshot(store)).toEqual({ a: 10, b: 15 });

    flush();
    expect(store.a).toBe(10);
    expect(store.b).toBe(15);
  });

  it('gives a memo that first reads a store key no one tracks yet the staged value, without losing later writes', () => {
    let store!: { untracked: number; tracked: number; nested: { value: number } };
    let setStore!: (fn: (draft: typeof store) => void) => void;

    createRoot((dispose) => {
      disposers.push(dispose);
      [store, setStore] = createStore({ untracked: 1, tracked: 1, nested: { value: 1 } });
      createEffect(
        () => store.tracked,
        () => {}
      );
    });
    flush();

    setStore((draft) => {
      draft.untracked = 2;
      draft.tracked = 2;
      draft.nested.value = 2;
    });

    let untracked!: () => number;
    let tracked!: () => number;
    let nested!: () => number;
    let lazy!: () => number;
    createRoot((dispose) => {
      disposers.push(dispose);
      untracked = createMemo(() => store.untracked);
      tracked = createMemo(() => store.tracked);
      nested = createMemo(() => store.nested.value);
      lazy = createMemo(() => store.untracked * 10, { lazy: true });
    });

    // A plain untracked read and a key already tracked elsewhere give the published value; the first tracking reader
    // of any other key (eager or lazy memo, nested or top-level) creates its node from the staged value.
    expect(store.untracked).toBe(1);
    expect(tracked()).toBe(1);
    expect(untracked()).toBe(2);
    expect(nested()).toBe(2);
    expect(lazy()).toBe(20);

    // The early node still receives the writes that follow.
    setStore((draft) => {
      draft.untracked = 3;
    });
    expect(untracked()).toBe(2);

    flush();
    expect(untracked()).toBe(3);
    expect(tracked()).toBe(2);
  });

  it('keeps a signal read in a new memo on the published value', () => {
    const [value, setValue] = createRoot((dispose) => {
      disposers.push(dispose);
      return createSignal(1);
    });
    setValue(2);

    const memo = createRoot((dispose) => {
      disposers.push(dispose);
      return createMemo(() => value(), { lazy: true });
    });

    expect(memo()).toBe(1);
    flush();
    expect(memo()).toBe(2);
  });
});

describe('createTransactionalStore', () => {
  it('composes sequential and nested transacts in the same turn and preserves return values', () => {
    const store = createRoot((dispose) => {
      disposers.push(dispose);
      return createTransactionalStore<{ a: number; b: number; c: number; opt?: string; items: number[] }>({
        a: 1,
        b: 2,
        c: 3,
        opt: 'keep',
        items: [1, 2]
      });
    });

    const summary = store.transact((draft) => {
      draft.a = 10;
      const inner = store.transact((nested) => {
        nested.b = nested.a + 5;
        delete nested.opt;
        nested.items.push(3);
        return { seenA: nested.a, seenB: nested.b };
      });
      draft.c = draft.b + 1;
      // Returning a plain object must NOT replace the store root.
      return inner;
    });

    expect(summary).toEqual({ seenA: 10, seenB: 15 });
    expect(store.peek((s) => s)).toEqual({ a: 10, b: 15, c: 16, items: [1, 2, 3] });
    expect(store.peek((s) => 'opt' in s)).toBe(false);

    // Sequential transact sees all staged writes from the first one before flush.
    const nextLength = store.transact((draft) => {
      draft.a += 1;
      draft.items = draft.items.filter((item) => item !== 2);
      return draft.items.length;
    });

    expect(nextLength).toBe(2);
    expect(store.peek((s) => ({ a: s.a, items: s.items }))).toEqual({ a: 11, items: [1, 3] });
    // Still pre-flush on the reactive proxy.
    expect(store.state.a).toBe(1);

    flush();
    expect(store.state.a).toBe(11);
    expect(store.state.b).toBe(15);
    expect(store.state.c).toBe(16);
    expect(store.state.items).toEqual([1, 3]);
    expect('opt' in store.state).toBe(false);
  });

  it('peek sees staged writes mid-transact and on untracked keys, and never subscribes tracking scopes', () => {
    const store = createRoot((dispose) => {
      disposers.push(dispose);
      return createTransactionalStore({ tracked: 1, untracked: 'init', nested: { flag: false } });
    });

    let peekEffectRuns = 0;
    createRoot((dispose) => {
      disposers.push(dispose);
      createEffect(
        () => store.peek((s) => s.tracked),
        () => {
          peekEffectRuns += 1;
        }
      );
    });
    flush();
    expect(peekEffectRuns).toBe(1);

    let midPeek = '';
    store.transact((draft) => {
      draft.untracked = 'staged';
      midPeek = store.peek((s) => s.untracked);
      draft.nested.flag = true;
      draft.tracked = 2;
    });

    expect(midPeek).toBe('staged');
    expect(store.peek((s) => s.untracked)).toBe('staged');
    expect(store.peek((s) => s.nested.flag)).toBe(true);
    expect(store.state.untracked).toBe('init');

    flush();
    expect(store.state.untracked).toBe('staged');
    expect(store.state.nested.flag).toBe(true);
    expect(peekEffectRuns).toBe(1);
  });

  it('read subscribes inside tracking scopes and reads staged writes elsewhere', () => {
    const store = createRoot((dispose) => {
      disposers.push(dispose);
      return createTransactionalStore({ count: 0 });
    });
    const seen: number[] = [];
    createRoot((dispose) => {
      disposers.push(dispose);
      createEffect(
        () => store.read((s) => s.count),
        (count) => {
          seen.push(count);
        }
      );
    });
    flush();

    store.transact((draft) => {
      draft.count = 5;
    });
    expect(store.read((s) => s.count)).toBe(5);
    expect(seen).toEqual([0]);

    flush();
    expect(seen).toEqual([0, 5]);
  });

  it('read in a new memo sees a staged key no one tracks, and a published one once an eager memo anchors it', () => {
    const store = createRoot((dispose) => {
      disposers.push(dispose);
      return createTransactionalStore({ loose: 0, anchored: 0 });
    });
    createRoot((dispose) => {
      disposers.push(dispose);
      createMemo(() => store.state.anchored);
    });
    flush();

    store.transact((draft) => {
      draft.loose = 1;
      draft.anchored = 1;
    });
    const [loose, anchored] = createRoot((dispose) => {
      disposers.push(dispose);
      return [createMemo(() => store.read((s) => s.loose)), createMemo(() => store.read((s) => s.anchored))];
    });

    expect(loose()).toBe(1);
    expect(anchored()).toBe(0);

    flush();
    expect(anchored()).toBe(1);
  });

  it('batches multiple same-turn transacts into a single effect run on the microtask flush without forcing flush', async () => {
    const observed: number[] = [];
    const store = createRoot((dispose) => {
      disposers.push(dispose);
      const created = createTransactionalStore({ x: 0, y: 0 });
      createEffect(
        () => created.state.x + created.state.y,
        (sum) => {
          observed.push(sum);
        }
      );
      return created;
    });

    await Promise.resolve();
    expect(observed).toEqual([0]);

    store.transact((draft) => {
      draft.x = 2;
    });
    store.transact((draft) => {
      draft.y = 3;
    });
    store.transact((draft) => {
      draft.x += draft.y;
    });

    // No forced flush happened during transact.
    expect(observed).toEqual([0]);
    expect(store.peek((s) => s.x + s.y)).toBe(8);

    await Promise.resolve();
    expect(observed).toEqual([0, 8]);
  });

  it('emits no STRICT_READ or owned-scope warnings from event handlers, and rejects transact in owned scopes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = document.createElement('div');
    document.body.append(host);

    let store!: ReturnType<typeof createTransactionalStore<{ count: number; lastSeen: number }>>;
    const unmount = render(() => {
      store = createTransactionalStore({ count: 0, lastSeen: 0 });
      return (
        <button
          type="button"
          onClick={() => {
            store.transact((draft) => {
              draft.count += 1;
            });
            const seen = store.peek((s) => s.count);
            store.transact((draft) => {
              draft.lastSeen = seen;
            });
          }}
        >
          {store.state.count}:{store.state.lastSeen}
        </button>
      );
    }, host);
    disposers.push(unmount);
    flush();

    const button = host.querySelector('button')!;
    button.click();
    button.click();
    expect(store.peek((s) => s)).toEqual({ count: 2, lastSeen: 2 });

    flush();
    expect(button.textContent).toBe('2:2');
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();

    // Calling transact inside a memo / owned scope must throw Solid's owned-scope write error.
    expect(() => {
      createRoot((dispose) => {
        disposers.push(dispose);
        const bad = createMemo(() => {
          store.transact((draft) => {
            draft.count += 1;
          });
          return store.state.count;
        });
        bad();
      });
    }).toThrow(/REACTIVE_WRITE_IN_OWNED_SCOPE/);
  });

  it('does not mutate a shared initial object or its nested plain objects/arrays when transacting', () => {
    const shared = { flag: false, nested: { count: 0 }, items: ['a'] };
    const first = createRoot((dispose) => {
      disposers.push(dispose);
      return createTransactionalStore(shared);
    });

    first.transact((draft) => {
      draft.flag = true;
      draft.nested.count = 42;
      draft.items.push('b');
    });
    flush();

    expect(shared).toEqual({ flag: false, nested: { count: 0 }, items: ['a'] });
    const second = createRoot((dispose) => {
      disposers.push(dispose);
      return createTransactionalStore(shared);
    });
    expect(second.peek((s) => s)).toEqual({ flag: false, nested: { count: 0 }, items: ['a'] });
  });
});
