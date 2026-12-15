import { expect, it } from 'vitest';
import { labDistance, mergeSimilar } from './mergeSimilar';

it('uses CIE76 rather than RGB distance', () => {
  expect(labDistance('#000000', '#ffffff')).toBeCloseTo(100, 3);
  expect(labDistance('#ff0000', '#00ff00')).toBeCloseTo(170.565, 2);
  expect(labDistance('#abcdef', '#abcdef')).toBe(0);
  expect(labDistance('#010101', '#000000')).toBe(labDistance('#000000', '#010101'));
});

it('promotes the first similar existing representative without mutating or truncating', () => {
  const history = ['#ff0000', '#808080', '#818181', '#0000ff'];
  expect(mergeSimilar(history, '#828282')).toEqual(['#808080', '#ff0000', '#818181', '#0000ff']);
  expect(history[0]).toBe('#ff0000');
  expect(mergeSimilar(history, '#00ff00')).toEqual(['#00ff00', ...history]);
  expect(mergeSimilar([], '#ff0000')).toEqual(['#ff0000']);
});

it('uses a strict threshold and removes exact repeats of the chosen representative', () => {
  const distance = labDistance('#808080', '#828282');
  expect(mergeSimilar(['#808080'], '#828282', distance)).toEqual(['#828282', '#808080']);
  expect(mergeSimilar(['#808080'], '#828282', distance + 0.001)).toEqual(['#808080']);
  expect(mergeSimilar(['#808080', '#000000', '#808080'], '#818181')).toEqual(['#808080', '#000000']);
});
