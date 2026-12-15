import { describe, expect, it } from 'vitest';
import { dialReading, pipState, rangePosition, trimFeed } from './createMatchHud';

describe('member pips', () => {
  it('preserves the own-player mark across death and respawn', () => {
    const member = { own: true, label: 'A', alive: true, respawnIn: 0 };
    expect(pipState(member)).toEqual({ inverted: false, marked: true, text: 'A' });
    expect(pipState({ ...member, alive: false, respawnIn: 2.1 })).toEqual({ inverted: true, marked: true, text: '3' });
    expect(pipState({ ...member, own: false, alive: false, respawnIn: -1 }).text).toBe('0');
  });
});

it('resolves all four dial readings in priority order', () => {
  expect(dialReading({ locked: 1.1, contested: true, occupants: 2 })).toEqual({
    kind: 'locked',
    text: '2',
    label: 'Locked'
  });
  expect(dialReading({ locked: 0, contested: true, occupants: 2 }).kind).toBe('contested');
  expect(dialReading({ locked: 0, contested: false, occupants: 2 }).text).toBe('×2');
  expect(dialReading({ locked: -1, contested: false, occupants: 0 }).kind).toBe('empty');
});

it('trims oldest entries and keeps newest at the bottom without changing input', () => {
  const feed = Object.freeze(['old', 'middle', 'new']);
  expect(trimFeed(feed, 2)).toEqual(['middle', 'new']);
  expect(trimFeed(feed, 8)).toEqual(feed);
  expect(trimFeed(feed, 0)).toEqual([]);
  expect(trimFeed(feed, -1)).toEqual([]);
  expect(trimFeed([], 2)).toEqual([]);
});

it('positions the default notch and current fill using nonzero minimums', () => {
  expect(rangePosition(1, 0.5, 2)).toBeCloseTo(1 / 3);
  expect(rangePosition(1.5, 0.5, 2)).toBeCloseTo(2 / 3);
  expect(rangePosition(-2, 0.5, 2)).toBe(0);
  expect(rangePosition(4, 0.5, 2)).toBe(1);
  expect(rangePosition(1, 1, 1)).toBe(0);
});
