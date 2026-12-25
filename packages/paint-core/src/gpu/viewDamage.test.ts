import { expect, it } from 'vitest';
import { defaultCamera } from '../camera';
import { createViewDamage } from './viewDamage';

const size = { width: 1024, height: 1024 };
const camera = defaultCamera();
const plan = (damage: ReturnType<typeof createViewDamage>, signature = 'view') =>
  damage.plan(signature, camera, size, size);

it('consumes changes independently for each view and skips unchanged presentation', () => {
  const a = createViewDamage(),
    b = createViewDamage();
  for (const view of [a, b]) view.presented(plan(view));
  for (const view of [a, b]) view.mark('0,0');
  const partial = plan(a);
  expect(partial.full).toBe(false);
  expect(partial.region!.width * partial.region!.height).toBeLessThan(1024 ** 2);
  a.presented(partial);
  expect(plan(a).region).toBeUndefined();
  expect(plan(b).region).toEqual(partial.region);
});

it('retains refinement or newer tile changes that arrive while an earlier frame is waiting', () => {
  const view = createViewDamage();
  view.presented(plan(view));
  view.mark('0,0');
  const old = plan(view);
  view.mark('-1,-1');
  view.presented(old);
  expect(plan(view).region!.width).toBeGreaterThan(old.region!.width!);
  const pending = plan(view);
  view.invalidate();
  view.presented(pending);
  expect(plan(view).full).toBe(true);
});

it('acknowledges offscreen changes and rebuilds when that camera later moves', () => {
  const view = createViewDamage();
  view.presented(plan(view));
  view.mark('100,100');
  const offscreen = plan(view);
  expect(offscreen.region).toBeUndefined();
  view.presented(offscreen);
  expect(plan(view).region).toBeUndefined();
  expect(plan(view, 'new-camera').full).toBe(true);
});

it('bounds dormant-view bookkeeping and keeps full invalidation until successful presentation', () => {
  const view = createViewDamage(2);
  view.presented(plan(view));
  for (const key of ['0,0', '1,0', '2,0']) view.mark(key);
  expect(plan(view).full).toBe(true);
  view.presented(plan(view));
  expect(plan(view).region).toBeUndefined();
});

it('unions disjoint writes until the latest frame is presented, including writes during a render', () => {
  const view = createViewDamage();
  view.presented(plan(view));
  view.mark('0,0', { x: 10, y: 20, width: 6, height: 8 });
  const pending = plan(view);
  expect(pending.region).toEqual({ x: 519, y: 529, width: 12, height: 14 });

  view.mark('0,0', { x: 80, y: 12, width: 4, height: 4 });
  view.presented(pending);
  expect(plan(view).region).toEqual({ x: 519, y: 521, width: 80, height: 22 });
});

it('never narrows a whole-tile change to a later write rectangle', () => {
  const view = createViewDamage();
  view.presented(plan(view));
  const bounds = { x: 10, y: 10, width: 2, height: 2 };
  view.mark('-1,-1', bounds);
  view.mark('-1,-1');
  view.mark('-1,-1', bounds);
  expect(plan(view).region).toEqual({ x: 254, y: 254, width: 260, height: 260 });
});

it('tells a change of pixels from another way of compositing them', () => {
  const view = createViewDamage();
  const { content } = plan(view);
  view.presented(plan(view));
  view.recompose();
  expect(plan(view)).toMatchObject({ full: true, content });

  view.presented(plan(view));
  view.mark('0,0');
  expect(plan(view).content).not.toBe(content);
  const marked = plan(view).content;
  view.invalidate();
  expect(plan(view)).toMatchObject({ full: true });
  expect(plan(view).content).not.toBe(marked);
});
