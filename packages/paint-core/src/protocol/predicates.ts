/** Checks for the data objects used in control payloads. */
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Sequence numbers and generations start at one. */
export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function uint32(value: unknown) { return counter(value) && value <= 0xffff_ffff; }

export function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
export function nonnegative(value: unknown) { return finite(value) && value >= 0; }
export function positive(value: unknown) { return finite(value) && value > 0; }
export function string(value: unknown): value is string { return typeof value === 'string'; }
export function bool(value: unknown): value is boolean { return typeof value === 'boolean'; }
export function id(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
export function oneOf(value: unknown, choices: readonly string[]) { return string(value) && choices.includes(value); }
export function optional(value: unknown, check: (value: unknown) => boolean) { return value === undefined || check(value); }
export function list(value: unknown, check: (value: unknown) => boolean) {
  if (!Array.isArray(value)) {
    return false;
  }
  for (const entry of value) {
    if (!check(entry)) {
      return false;
    }
  }
  return true;
}
