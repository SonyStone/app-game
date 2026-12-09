/** Deterministic pseudo-random generator used to make fuzzed sequences reproducible from a seed. */
export type SeededPrng = {
  /** Normalized unsigned 32-bit seed that initialized this generator. */
  readonly seed: number;
  /** Returns the next uniformly distributed unsigned 32-bit integer. */
  uint32(): number;
  /** Returns the next floating-point value in `[0, 1)`. */
  next(): number;
  /** Returns an integer in `[min, max]` inclusive. Throws when `min > max`. */
  int(min: number, max: number): number;
  /** Returns a floating-point value in `[min, max)`. Throws when `min > max`. */
  float(min: number, max: number): number;
  /** Returns `true` with the given probability (default `0.5`). */
  bool(probability?: number): boolean;
  /** Returns one element from a non-empty array. Throws when `items` is empty. */
  pick<T>(items: readonly T[]): T;
  /** Picks one value with probability proportional to its positive `weight`. */
  weighted<T>(entries: readonly WeightedEntry<T>[]): T;
  /** Derives an independent child generator from the current stream. */
  fork(): SeededPrng;
};

/** One candidate value and its relative selection weight for {@link SeededPrng.weighted}. */
export type WeightedEntry<T> = {
  readonly value: T;
  readonly weight: number;
};

/**
 * Creates a deterministic Mulberry32 generator from `seed`.
 *
 * Uses pure 32-bit integer arithmetic so identical seeds produce identical sequences across JS runtimes.
 */
export function createPrng(seed: number): SeededPrng {
  const normalizedSeed = seed >>> 0;
  let state = normalizedSeed;

  return {
    seed: normalizedSeed,
    uint32,
    next,
    int,
    float,
    bool,
    pick,
    weighted,
    fork: () => createPrng(uint32())
  };

  function uint32(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (mixed ^ (mixed >>> 14)) >>> 0;
  }

  function next(): number {
    return uint32() / 0x1_0000_0000;
  }

  function int(min: number, max: number): number {
    const low = Math.ceil(min);
    const high = Math.floor(max);
    if (low > high) {
      throw new Error(`Invalid integer range [${min}, ${max}].`);
    }

    return low + Math.floor(next() * (high - low + 1));
  }

  function float(min: number, max: number): number {
    if (min > max) {
      throw new Error(`Invalid float range [${min}, ${max}].`);
    }

    return min + next() * (max - min);
  }

  function bool(probability = 0.5): boolean {
    return next() < probability;
  }

  function pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty list.');
    }

    return items[int(0, items.length - 1)]!;
  }

  function weighted<T>(entries: readonly WeightedEntry<T>[]): T {
    let total = 0;
    for (const entry of entries) {
      if (entry.weight > 0) {
        total += entry.weight;
      }
    }

    if (total <= 0) {
      throw new Error('Weighted selection requires at least one entry with positive weight.');
    }

    let threshold = next() * total;
    let fallback: T | undefined;
    for (const entry of entries) {
      if (entry.weight <= 0) {
        continue;
      }

      fallback = entry.value;
      threshold -= entry.weight;
      if (threshold < 0) {
        return entry.value;
      }
    }

    return fallback!;
  }
}
