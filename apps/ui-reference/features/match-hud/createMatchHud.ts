/** One member's appearance; death changes the content and polarity, never its slot. */
export function pipState(member: { alive: boolean; respawnIn: number; own: boolean; label: string }) {
  return {
    inverted: !member.alive,
    marked: member.own,
    text: member.alive ? member.label : String(Math.ceil(Math.max(0, member.respawnIn)))
  };
}

/** Exclusive dial centre content. Lock wins over contest, which wins over occupancy. */
export function dialReading(state: { locked: number; contested: boolean; occupants: number }) {
  if (state.locked > 0) {
    return { kind: 'locked', text: String(Math.ceil(state.locked)), label: 'Locked' } as const;
  }

  if (state.contested) {
    return { kind: 'contested', text: '×', label: 'Contested' } as const;
  }

  if (state.occupants > 0) {
    return { kind: 'occupied', text: `×${Math.floor(state.occupants)}`, label: 'On point' } as const;
  }

  return { kind: 'empty', text: '', label: 'Open' } as const;
}

/** Keeps the newest entries of an oldest-first feed, without reordering or mutating input. */
export function trimFeed<T>(entries: readonly T[], limit: number): T[] {
  const count = Math.max(0, Math.floor(limit));

  return count === 0 ? [] : entries.slice(-count);
}

/** Normalized fill/notch position on the same finite range; collapsed ranges return zero. */
export function rangePosition(value: number, min: number, max: number) {
  if (max <= min) {
    return 0;
  }

  return Math.max(0, Math.min(1, (value - min) / (max - min)));
}
