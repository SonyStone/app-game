/** Options controlling delta-debugging minimization in {@link shrinkSequence}. */
export type ShrinkOptions = {
  /** Maximum number of predicate evaluations before returning the best sequence found so far. Default `500`. */
  readonly maxEvaluations?: number;
  /**
   * Verifies that the initial full sequence reproduces the failure before shrinking. Default `true`.
   * When `false`, assumes the caller already observed the initial failure.
   */
  readonly verifyInitial?: boolean;
};

/** Outcome of delta-debugging minimization over a failing sequence. */
export type ShrinkResult<T> = {
  /** Minimal (1-minimal when not capped by `maxEvaluations`) subsequence that still satisfies the predicate. */
  readonly minimized: readonly T[];
  /** Length of the input sequence before shrinking. */
  readonly originalLength: number;
  /** Number of predicate invocations actually executed (memoized repeats are skipped). */
  readonly evaluations: number;
  /** Whether the returned sequence is strictly shorter than the input. */
  readonly reduced: boolean;
  /** Whether the failure predicate held for the initial sequence (always `true` when `verifyInitial` is `false`). */
  readonly reproduced: boolean;
};

/**
 * Minimizes a failing action sequence with Zeller & Hildebrandt delta debugging (`ddmin`).
 *
 * Repeatedly splits the current failing sequence into `n` chunks and tests both individual chunks and their
 * complements until no single element can be removed while keeping `fails(candidate)` truthy (1-minimal), or until
 * `maxEvaluations` is reached. Candidate subsets are memoized by original element indices so identical subsequences are
 * never evaluated twice.
 */
export async function shrinkSequence<T>(
  sequence: readonly T[],
  fails: (candidate: readonly T[]) => boolean | Promise<boolean>,
  options: ShrinkOptions = {}
): Promise<ShrinkResult<T>> {
  const maxEvaluations = options.maxEvaluations ?? defaultMaxEvaluations;
  const verifyInitial = options.verifyInitial ?? true;
  const indexed: IndexedItem<T>[] = sequence.map((item, index) => ({ item, index }));
  const cache = new Map<string, boolean>();
  let evaluations = 0;

  const test = async (candidate: readonly IndexedItem<T>[]): Promise<boolean> => {
    const key = candidate.map((entry) => entry.index).join(',');
    const cached = cache.get(key);
    if (cached !== undefined) {
      return cached;
    }

    if (evaluations >= maxEvaluations) {
      return false;
    }

    evaluations++;
    const result = Boolean(await fails(candidate.map((entry) => entry.item)));
    cache.set(key, result);
    return result;
  };

  if (indexed.length === 0) {
    const emptyFails = verifyInitial ? await test([]) : true;
    return {
      minimized: [],
      originalLength: 0,
      evaluations,
      reduced: false,
      reproduced: emptyFails
    };
  }

  if (verifyInitial) {
    const initialFails = await test(indexed);
    if (!initialFails) {
      return {
        minimized: [...sequence],
        originalLength: sequence.length,
        evaluations,
        reduced: false,
        reproduced: false
      };
    }
  } else {
    cache.set(indexed.map((entry) => entry.index).join(','), true);
  }

  // Check the empty sequence once so failures independent of all actions shrink to [].
  if (await test([])) {
    return {
      minimized: [],
      originalLength: sequence.length,
      evaluations,
      reduced: sequence.length > 0,
      reproduced: true
    };
  }

  let current: IndexedItem<T>[] = indexed;
  let granularity = 2;

  while (current.length >= 2 && evaluations < maxEvaluations) {
    const chunks = partition(current, Math.min(granularity, current.length));
    let reducedInRound = false;

    // Phase 1: check whether a single chunk already reproduces the failure.
    for (const chunk of chunks) {
      if (evaluations >= maxEvaluations) {
        break;
      }

      if (await test(chunk)) {
        current = chunk;
        granularity = 2;
        reducedInRound = true;
        break;
      }
    }

    if (reducedInRound) {
      continue;
    }

    // Phase 2: check whether removing one chunk (testing its complement) still reproduces the failure.
    if (chunks.length > 2) {
      for (let omit = 0; omit < chunks.length; omit++) {
        if (evaluations >= maxEvaluations) {
          break;
        }

        const complement = joinWithout(chunks, omit);
        if (await test(complement)) {
          current = complement;
          granularity = Math.max(granularity - 1, 2);
          reducedInRound = true;
          break;
        }
      }
    }

    if (reducedInRound) {
      continue;
    }

    if (granularity >= current.length) {
      break;
    }

    granularity = Math.min(current.length, granularity * 2);
  }

  const minimized = current.map((entry) => entry.item);
  return {
    minimized,
    originalLength: sequence.length,
    evaluations,
    reduced: minimized.length < sequence.length,
    reproduced: true
  };
}

type IndexedItem<T> = {
  readonly item: T;
  readonly index: number;
};

/** Splits `items` into `parts` contiguous non-empty slices whose sizes differ by at most 1. */
function partition<T>(items: readonly T[], parts: number): T[][] {
  const result: T[][] = [];
  const base = Math.floor(items.length / parts);
  const remainder = items.length % parts;
  let offset = 0;

  for (let index = 0; index < parts; index++) {
    const size = base + (index < remainder ? 1 : 0);
    if (size > 0) {
      result.push(items.slice(offset, offset + size));
      offset += size;
    }
  }

  return result;
}

/** Concatenates every chunk except `omit`. */
function joinWithout<T>(chunks: readonly (readonly T[])[], omit: number): T[] {
  const result: T[] = [];
  for (let index = 0; index < chunks.length; index++) {
    if (index !== omit) {
      result.push(...chunks[index]!);
    }
  }

  return result;
}

/** Default ceiling on ddmin predicate calls to keep slow browser shrinks bounded. */
const defaultMaxEvaluations = 500;
