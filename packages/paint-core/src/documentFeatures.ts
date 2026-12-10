/** Owns a JSON snapshot so later commands cannot mutate past document versions. */
export function snapshotFeatures(features: Readonly<Record<string, unknown>>) {
  return freezePlainData(structuredClone(features));
}

/** Freezes owned plain data recursively, leaving opaque transport types to their owning engine. */
export function freezePlainData<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value) &&
      (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      freezePlainData(child);
    }
  }
  return value;
}

/** Serializes JSON-compatible data with recursively ordered object keys and original array order. */
export function canonicalJson(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return item;
    }
    const entries = Object.entries(item);
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return Object.fromEntries(entries);
  });
}
