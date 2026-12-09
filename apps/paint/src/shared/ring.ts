/** Keeps the latest entries up to capacity and reads them in insertion order. */
export function ring<T>(capacity: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new Error('Trace capacity must be a positive integer.');
  }

  const entries: T[] = [];
  let next = 0;
  return {
    push(value: T) {
      entries[next] = value;
      next = (next + 1) % capacity;
    },
    items: () => entries.length < capacity ? [...entries] : [...entries.slice(next), ...entries.slice(0, next)],
    clear() {
      entries.length = 0;
      next = 0;
    }
  };
}
