import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Jog dial undo',
  summary: 'Circle a pebble to undo counter-clockwise and redo clockwise, one history state per notch.',
  aliases: [
    { name: 'Jog wheel', where: 'Rotary transport controls' },
    { name: 'Rotary scrub', where: 'Timeline navigation' },
    { name: 'Circular scrubber', where: 'Touch editors' },
    { name: 'Undo dial', where: 'Drawing apps' },
    { name: 'Rewind ring', where: 'Paint Zen variant' }
  ],
  misnomers: [
    'circle to undo',
    'spin around the little dot',
    'history wheel',
    'turn back the drawing',
    'крутить чтобы отменить',
    'кольцо отмены',
    'мотать историю по кругу'
  ],
  tags: [
    'workspace',
    'canvas',
    'value-input',
    'gesture:rotate',
    'gesture:scrub',
    'input:touch',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    {
      part: 'history',
      name: 'History strip',
      role: 'Nine states; the dark block is selected and dashed blocks are redo states.'
    },
    { part: 'counter', name: 'Current state', role: 'Absolute history index, announced after selection.' },
    { part: 'dial', name: 'Gesture band', role: 'A lone finger starts circling here, outside the pebble.' },
    { part: 'pebble', name: 'Pebble', role: 'Center of rotation and relative step count.' },
    { part: 'ring', name: 'Rewind ring', role: 'Hairline circle through the active finger.' },
    { part: 'ticks', name: 'Notches', role: 'One mark every 24 degrees.' },
    { part: 'arc', name: 'Turned arc', role: 'Dark accumulated turn, capped visually at one revolution.' },
    { part: 'controls', name: 'History buttons', role: 'Undo, reset and redo without a circular gesture.' }
  ],
  motion: [
    {
      part: 'arc',
      when: 'circle',
      property: 'SVG path',
      change: 'Follows the unwrapped angle immediately, without momentum',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    { rule: 'Unwrap each angular delta across ±π.', why: 'Crossing the left seam must not jump a full revolution.' },
    {
      rule: 'Count from the accumulated angle, not individual movement events.',
      why: 'Rounding each event loses small turns and returning to an angle must retrace the same step.'
    },
    {
      rule: 'Limit the angle to the steps history accepted.',
      why: 'Overturning at an end must be forgotten so reversal responds without unwinding.'
    },
    {
      rule: 'Ignore the dead center and palm-sized touches.',
      why: 'Angles near the center are unstable and resting hands must not undo.'
    },
    {
      rule: 'Hand the first finger to the canvas when the second arrives.',
      why: 'The canvas missed its consumed initial press and otherwise cannot begin a normal pinch.'
    },
    {
      rule: 'Scope starts to the surface and moves to the pointer ID.',
      why: 'Simultaneous previews and unrelated fingers must not change another dial.'
    }
  ],
  related: [
    { slug: 'history-slider', relation: 'The linear form selects history along a track instead of circling a center.' }
  ],
  sources: [{ label: 'Paint Zen rewind gesture', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Pure dial extraction', path: 'apps/ui-reference/features/history-dial/createDial.ts' },
    { label: 'Headless touch binding', path: 'apps/ui-reference/features/history-dial/createRewind.ts' },
    { label: 'Paint angle unwrapping', path: 'apps/paint-lab/src/variants/zen/dial.ts' },
    { label: 'Paint rewind and hand-over', path: 'apps/paint-lab/src/variants/zen/createRewind.ts' },
    { label: 'Paint ring geometry', path: 'apps/paint-lab/src/variants/zen/RewindRing.tsx' },
    { label: 'Paint geometry tests', path: 'apps/paint-lab/src/variants/zen/geometry.test.ts' }
  ],
  story: async (play) => {
    play.use('touch');
    await play.frame('Six edits made; circle the pebble to travel through history.');
    const at = (degrees: number) => ({
      part: 'dial',
      x: 0.5 + 0.36 * Math.cos((degrees * Math.PI) / 180),
      y: 0.5 + 0.36 * Math.sin((degrees * Math.PI) / 180)
    });
    await play.moveTo(at(0));
    play.down();
    for (const angle of [-30, -60, -90]) {
      await play.moveTo(at(angle), { durationMs: 140 });
    }
    await play.frame('Counter-clockwise crosses three undo notches.');
    for (const angle of [-120, -150, -180, -210, -240, -270]) {
      await play.moveTo(at(angle), { durationMs: 140 });
    }
    await play.frame('Past the beginning: state zero stays selected and excess turn is forgotten.');
    for (const angle of [-240, -210, -180]) {
      await play.moveTo(at(angle), { durationMs: 140 });
    }
    await play.frame('Reverse clockwise: redo begins within a notch, without unwinding the excess.');
    for (const angle of [-150, -120, -90, -60, -30, 0, 30, 60, 90]) {
      await play.moveTo(at(angle), { durationMs: 140 });
    }
    await play.frame('Past the newest state: the dial clamps at eight.');
    play.up();
    await play.frame('Release hides the ring and keeps the selected state.');
    await play.wait(300);
  }
});
