import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Floating button with fan menu',
  summary:
    'A draggable disc opens commands toward the available space; holding it still turns the next slide into a value scrub.',
  aliases: [
    { name: 'AssistiveTouch', where: 'iOS' },
    { name: 'Speed dial', where: 'Material floating action button' },
    { name: 'Quick ball' },
    { name: 'Arc menu' },
    { name: 'Fan menu' }
  ],
  misnomers: [
    'floating circle that opens tools',
    'draggable dot with buttons around it',
    'little ball in the corner',
    'плавающая кнопка с веером инструментов',
    'кружок сбоку который можно перетащить',
    'меню вокруг шарика'
  ],
  tags: [
    'menu',
    'overlay',
    'workspace',
    'value-input',
    'gesture:tap',
    'gesture:drag',
    'gesture:long-press',
    'gesture:scrub',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:fade',
    'origin:paint'
  ],
  parts: [
    {
      part: 'surface',
      name: 'Placement track',
      role: 'The disc center stays on an inset rectangle; its saved fractions survive resizing.'
    },
    {
      part: 'pebble',
      name: 'Floating disc',
      role: 'Tap to toggle tools, drag to place, or hold for 380 ms to arm scrubbing.'
    },
    {
      part: 'fan',
      name: 'Adaptive fan',
      role: 'Opens toward free space, using a half circle at an edge and roughly a quarter circle in a corner.'
    },
    {
      part: 'item',
      name: 'Command',
      role: 'A 44 px target on a ring that grows until its visible arc fits the items.'
    },
    {
      part: 'readout',
      name: 'Value readout',
      role: 'Reports brush size and opacity on the feature page while a hold locks to a scrub axis; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'item',
      when: 'open',
      property: 'left, top, opacity',
      change: 'disc center → fitted ring; opacity 0 → 1',
      durationMs: 180,
      easing: 'easeOut'
    }
  ],
  pitfalls: [
    {
      rule: 'Save fractions of the inset track.',
      why: 'Raw pixels leave the disc in the wrong relative position after resizing or rotation.'
    },
    {
      rule: 'Fit each ring to the visible arc before placing commands.',
      why: 'Keeping the same radius in a corner clips commands or crowds their targets.'
    },
    {
      rule: 'Decide carry before hold; lock the scrub axis after hold.',
      why: 'A gesture must never move the disc and change the brush at the same time.'
    },
    {
      rule: 'Compress the scrub range near an edge.',
      why: 'A value limit must remain reachable even with little travel on one side.'
    },
    {
      rule: 'Keep pointer identity and cancel pending timers.',
      why: 'Other fingers and other previews must not finish this interaction; disposal must not fire a late hold.'
    },
    {
      rule: 'Offer a list when the view cannot fit a ring.',
      why: 'The extracted source fallback can place commands outside a tiny view. This demo uses only four commands in one ring.'
    }
  ],
  related: [
    {
      slug: 'marking-menu',
      relation:
        'Chooses by remembered direction from an invocation point; this fan reflows around a persistent draggable button.'
    },
    { slug: 'scrub-number', relation: 'A visible number field offers direct value scrubbing without a hold.' },
    { slug: 'navigation-puck', relation: 'A floating puck controls navigation rather than opening commands.' }
  ],
  sources: [{ label: 'Paint Zen studio pebble and fan', href: '/paint/zen', author: 'this workspace' }],
  implementations: [
    { label: 'Fractional placement and pen dodge geometry', path: 'apps/paint-lab/src/variants/zen/placement.ts' },
    { label: 'Visible arc and expanding rings', path: 'apps/paint-lab/src/variants/zen/fanLayout.ts' },
    { label: 'Carry, hold and scrub arbitration', path: 'apps/paint-lab/src/variants/zen/Pebble.tsx' },
    { label: 'Edge-compressed scrub values', path: 'apps/paint-lab/src/variants/zen/scrub.ts' },
    { label: 'Pen hover dwell', path: 'apps/paint-lab/src/variants/zen/createPebble.ts' },
    { label: 'Tap versus hold', path: 'apps/paint-lab/src/variants/zen/tapOrHold.ts' }
  ],
  story: async (play) => {
    await play.frame('A floating disc rests halfway down the left edge.');
    await play.click('pebble');
    await play.wait(240);
    await play.frame('Tap: four commands fan into the open half of the surface.');
    await play.click('pebble');
    await play.drag({ part: 'surface', x: 0.02, y: 0.02 }, { from: 'pebble', durationMs: 450 });
    await play.frame('Drag before the hold threshold to carry the disc into a corner.');
    await play.click('pebble');
    await play.wait(240);
    await play.frame('The corner narrows the visible arc; the ring grows to fit all four commands.');
    await play.click('pebble');
    await play.moveTo('pebble');
    play.down();
    await play.wait(450);
    await play.frame('Hold still: the next slide adjusts a value instead of moving the disc.');
    await play.moveTo({ part: 'surface', x: 0.55, y: 0.12 }, { durationMs: 600 });
    await play.frame('Slide horizontally: opacity changes, with the disc staying in its corner.');
    play.up();
    await play.drag({ part: 'surface', x: 0.02, y: 0.5 }, { from: 'pebble', durationMs: 450 });
    await play.wait(350);
  }
});
