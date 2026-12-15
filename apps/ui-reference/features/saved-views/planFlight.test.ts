import { expect, it } from 'vitest';
import { easeFlight, planFlight, type Camera } from './planFlight';

const camera: Camera = { x: 0, y: 0, zoom: 1, rotation: 0 };

it('returns exact endpoints, including a wrapped destination rotation', () => {
  const to = { x: 100, y: 25, zoom: 0.25, rotation: Math.PI * 2 - 0.2 };
  const flight = planFlight(camera, to);
  expect(flight.at(0)).toEqual(camera);
  expect(flight.at(1)).toEqual(to);
  expect(flight.at(0.5).rotation).toBeCloseTo(-0.1);
});

it('pulls back during travel and keeps finite positive zoom throughout', () => {
  const flight = planFlight(camera, { ...camera, x: 30 });
  expect(flight.at(0.5).zoom).toBeGreaterThan(1);
  expect(flight.at(0.5).x).toBeCloseTo(15);
  for (let step = 0; step <= 100; step++) {
    const value = flight.at(step / 100);
    expect(Object.values(value).every(Number.isFinite)).toBe(true);
    expect(value.zoom).toBeGreaterThan(0);
  }
});

it('uses geometric zoom without translation and handles identical views', () => {
  expect(planFlight(camera, { ...camera, zoom: 4 }).at(0.5).zoom).toBeCloseTo(2);
  expect(planFlight(camera, camera).at(0.5)).toEqual(camera);
});

it('scales flight duration with path length, bounded to 1100–4000 ms', () => {
  const tiny = planFlight(camera, camera).duration;
  const short = planFlight(camera, { ...camera, x: 1 }).duration;
  const long = planFlight(camera, { ...camera, x: 1e5 }).duration;
  expect(tiny).toBe(1100);
  expect(short).toBeGreaterThan(tiny);
  expect(long).toBeGreaterThan(short);
  expect(long).toBe(4000);
  expect(easeFlight(0)).toBe(0);
  expect(easeFlight(1)).toBe(1);
  expect(easeFlight(0.5)).toBe(0.5);
});
