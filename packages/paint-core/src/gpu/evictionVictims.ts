/**
 * Chooses up to `count` least-recently-used resident tiles to evict. Tiles in `pinned` are never chosen: a render
 * batch pins the members it already loaded but has not drawn yet, so loading the rest of that batch cannot recycle
 * them. Keys in `reuse` are only hints, evicted last in LRU order if the current deposit needs their slots.
 */
export function evictionVictims<Tile extends { used: number }>(
  cache: ReadonlyMap<string, Tile>,
  count: number,
  pinned?: ReadonlySet<string>,
  reuse?: ReadonlySet<string>
): [string, Tile][] {
  return [...cache]
    .filter(([id]) => !pinned?.has(id))
    .sort(([a, left], [b, right]) => {
      if (reuse && reuse.has(a) !== reuse.has(b)) {
        return reuse.has(a) ? 1 : -1;
      }

      return left.used - right.used;
    })
    .slice(0, count);
}
