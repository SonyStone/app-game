import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Multi-finger tap and long press',
  summary:
    'Tap with two or three fingers for history commands, or hold one finger still until a ring fills, while sharing the canvas with pinch navigation.',
  aliases: [
    { name: 'Two-finger tap to undo', where: 'Procreate' },
    { name: 'Three-finger tap to redo', where: 'Procreate' },
    { name: 'Touch shortcuts', where: 'drawing apps' },
    { name: 'Long-press eyedropper', where: 'painting canvases' },
    { name: 'Press-and-hold ring', where: 'hold feedback' }
  ],
  misnomers: [
    'tap with two fingers to go back',
    'hold down until the circle fills',
    'pinch that accidentally undoes',
    'два пальца отменяют действие',
    'зажать палец чтобы появилась пипетка',
    'кружок заполняется под пальцем'
  ],
  tags: [
    'canvas',
    'workspace',
    'gesture:tap',
    'gesture:multi-finger',
    'gesture:long-press',
    'gesture:pinch',
    'input:touch',
    'input:mouse',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'canvas', name: 'Gesture canvas', role: 'Owns contact sessions and prevents browser panning.' },
    {
      part: 'view',
      name: 'Pinchable view',
      role: 'Follows translation and scale until a shortcut restores the starting camera.'
    },
    {
      part: 'history',
      name: 'History controls',
      role: 'Counts undo and redo commands and offers direct button alternatives.'
    },
    {
      part: 'hold-ring',
      name: 'Hold ring',
      role: 'Fills around the original press from 120 ms into the 500 ms hold, so a quick tap never shows it.'
    },
    { part: 'status', name: 'Result', role: 'Reports recognition without announcing every pointer move.' }
  ],
  motion: [
    {
      part: 'hold-ring',
      when: 'one contact stays still',
      property: 'stroke-dashoffset',
      change: '126 → 0 around a 20 px radius circle, shown after 120 ms',
      durationMs: 380,
      delayMs: 120,
      easing: 'linear'
    },
    {
      part: 'view',
      when: 'drag or pinch',
      property: 'transform: translate, scale',
      change: 'follows contacts; snaps back on a shortcut',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Remember the largest simultaneous finger count until all fingers lift.',
      why: 'A three-finger tap ends with one finger on screen, but still means redo.'
    },
    {
      rule: 'Reject a session permanently after any finger exceeds 10 px.',
      why: 'A pinch that returns to its starting position must not become an undo tap.'
    },
    {
      rule: 'Restore the initial camera before dispatching a shortcut.',
      why: 'Resting fingers can move the view slightly before recognition.'
    },
    {
      rule: 'Cancel pending holds on extra fingers, lifting, cancellation or excess movement.',
      why: 'A third finger must not restart a one-finger hold after the second finger cancelled it.'
    },
    {
      rule: 'Keep navigation locked after a hold until every contact lifts.',
      why: 'Adding another finger must not cause the camera to jump.'
    }
  ],
  related: [
    { slug: 'pan-zoom', relation: 'Navigation shares the same contacts; shortcuts restore its provisional movement.' },
    { slug: 'eyedropper-loupe', relation: 'A hold can activate sampling at the reported point.' }
  ],
  sources: [{ label: 'Paint touch input and hold recognizers', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Touch sessions, tap detection and camera rollback', path: 'packages/paint-core/src/input.ts' },
    { label: 'Puck press ring', path: 'apps/paint-lab/src/variants/puck/createSummon.ts' },
    {
      label: 'Two-finger hold with snapshot restoration',
      path: 'apps/paint-lab/src/variants/command/createTwoFingerHold.ts'
    }
  ],
  story: async (play) => {
    await play.frame('A shared canvas accepts navigation and touch shortcuts.');
    await play.multiTap(2, 'canvas');
    await play.frame('Two fingers undo once; the starting view is restored.');
    await play.wait(500);
    await play.multiTap(3, 'canvas');
    await play.frame('Three fingers redo once, even though they lift separately.');
    play.use('touch');
    await play.moveTo({ part: 'canvas', x: 0.5, y: 0.5 });
    play.down();
    await play.wait(60);
    await play.frame('One finger stays still while the hold ring fills.');
    await play.wait(600);
    await play.frame('The completed hold locks navigation until every finger lifts.');
    play.up();
    await play.pinch('canvas', { scale: 1.35, pan: { x: 12, y: -8 }, durationMs: 650 });
    await play.frame('A pinch changes the view without incrementing either history counter.');
    await play.wait(700);
  }
});
