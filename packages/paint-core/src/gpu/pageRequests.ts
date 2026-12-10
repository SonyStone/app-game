/**
 * Page demand for one shared virtual-texture atlas viewed by several canvas targets.
 *
 * Each target owns a `PageDemand` that it restarts at the beginning of its own frame. Restarting one target never
 * drops another target's requests, wanted pages or displayed entries, so interleaved target frames cannot cancel each
 * other's in-flight loads or evict each other's visible atlas slots.
 */
export function createPageRequests<Page>() {
  const demands = new Set<DemandState<Page>>();
  let mergedRequests: DemandState<Page>['requests'] | undefined;

  return {
    /** Registers one target's demand. Call `release()` when the target is detached. */
    demand(): PageDemand<Page> {
      const state: DemandState<Page> = { requests: new Map(), wanted: new Set(), used: new Set() };
      demands.add(state);

      return {
        begin(pinned) {
          state.requests.clear();
          mergedRequests = undefined;
          state.wanted = new Set(pinned);
          state.used.clear();
        },
        want(key) {
          state.wanted.add(key);
        },
        request(key, page, priority) {
          state.wanted.add(key);
          state.requests.set(key, { page, priority });
          mergedRequests = undefined;
        },
        use(key) {
          state.used.add(key);
        },
        has(key) {
          return state.wanted.has(key);
        },
        release() {
          demands.delete(state);
          mergedRequests = undefined;
        }
      };
    },

    /** Number of registered targets; the atlas budget is shared between them. */
    get targets() {
      return demands.size;
    },

    /** True while any target's current frame still needs `key`. Loads for unwanted pages are obsolete. */
    wanted(key: string) {
      for (const state of demands) {
        if (state.wanted.has(key)) {
          return true;
        }
      }

      return false;
    },

    /** True when any target displayed the atlas entry in its latest frame; such entries must not be recycled. */
    inUse(key: string) {
      for (const state of demands) {
        if (state.used.has(key)) {
          return true;
        }
      }

      return false;
    },

    /** Distinct requested pages across all targets. */
    pending() {
      return merged().size;
    },

    /**
     * Removes the request with the lowest priority value. Ties keep target registration order, then request order.
     * With `reserve`, take the first matching request in that order so coarse coverage cannot starve behind detail.
     */
    take(reserve?: (key: string) => boolean): { key: string; page: Page } | undefined {
      const candidates = merged();
      let key: string | undefined;
      let chosen: { page: Page; priority: number } | undefined;
      for (const [candidateKey, request] of candidates) {
        if (reserve?.(candidateKey)) {
          key = candidateKey;
          chosen = request;
          break;
        }

        if (!chosen || request.priority < chosen.priority) {
          key = candidateKey;
          chosen = request;
        }
      }

      if (key === undefined || !chosen) {
        return undefined;
      }

      for (const state of demands) {
        state.requests.delete(key);
      }
      mergedRequests?.delete(key);

      return { key, page: chosen.page };
    },

    /** Drops every target's requests, for example when the atlas is destroyed. */
    clear() {
      for (const state of demands) {
        state.requests.clear();
      }
      mergedRequests = undefined;
    }
  };

  /** Reuses the merged queue across takes until a target changes its demand. */
  function merged() {
    if (mergedRequests) {
      return mergedRequests;
    }

    // Replacing a shared request keeps its first insertion position, even if a later target supplies its priority.
    const result = new Map<string, { page: Page; priority: number }>();
    for (const state of demands) {
      for (const [key, request] of state.requests) {
        const existing = result.get(key);
        if (!existing || request.priority < existing.priority) {
          result.set(key, request);
        }
      }
    }

    mergedRequests = result;
    return mergedRequests;
  }
}

/** One target's view of the shared page demand, restarted by `begin` for each of its frames. */
export type PageDemand<Page> = {
  /** Starts a frame: keeps only the pinned coverage wanted and forgets this target's previous requests/uses. */
  begin(pinned: Iterable<string>): void;
  /** Marks a page needed by this frame without requesting a load (it is already resident). */
  want(key: string): void;
  /** Requests a load; lower priorities load first. Also marks the page wanted. */
  request(key: string, page: Page, priority: number): void;
  /** Records that this frame displays the resident atlas entry `key`. */
  use(key: string): void;
  /** Whether this frame already wants `key`, by `want`, `request` or the pinned coverage. */
  has(key: string): boolean;
  /** Unregisters this target; its requests no longer keep loads valid. */
  release(): void;
};

type DemandState<Page> = {
  requests: Map<string, { page: Page; priority: number }>;
  wanted: Set<string>;
  used: Set<string>;
};
