import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Hold-to-snap shape',
  summary: 'Draw a loose line or ellipse, pause with the pen down, then move to adjust the recognised shape.',
  aliases: [
    { name: 'QuickShape', where: 'Procreate' },
    { name: 'Shape recognition' },
    { name: 'Hold to straighten' },
    { name: 'Snap stroke to line/ellipse' }
  ],
  misnomers: [
    'hold the pen to make a perfect circle',
    'my wobbly line straightens when I stop',
    'draw then pause to tidy the shape',
    'зажать перо чтобы выпрямить линию',
    'нарисовать круг и подержать',
    'неровная линия сама становится прямой'
  ],
  tags: [
    'canvas',
    'workspace',
    'gesture:drag',
    'gesture:long-press',
    'gesture:multi-finger',
    'input:mouse',
    'input:touch',
    'input:pen',
    'origin:paint'
  ],
  parts: [
    { part: 'pad', name: 'Drawing pad', role: 'Contains one replaceable stroke and its controls.' },
    { part: 'canvas', name: 'Stroke surface', role: 'Collects CSS-pixel samples, then draws the fitted shape.' },
    {
      part: 'hint',
      name: 'Recognition hint',
      role: 'Names the detected shape while adjusting and for 900 ms after release.'
    },
    { part: 'clear', name: 'Clear button', role: 'Discards the stroke without requiring a drawing gesture.' }
  ],
  motion: [
    {
      part: 'canvas',
      when: 'hold',
      property: 'stroke geometry',
      change: 'Freehand samples → fitted line or ellipse after resting within 4 px',
      durationMs: 0,
      delayMs: 500,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Measure rest from a fixed anchor in CSS pixels.',
      why: 'Comparing only successive events lets slow travel masquerade as a stationary hold.'
    },
    {
      rule: 'Keep recognition independent of pressure.',
      why: 'Geometry should recognise the same stroke from mouse, touch and pen.'
    },
    {
      rule: 'Freeze the original fit for adjustment.',
      why: 'Repeatedly fitting the transformed shape accumulates drift and loses the original ellipse when constraints are released.'
    },
    {
      rule: 'Cancel timers and filter pointer ids.',
      why: 'A lifted pen, another preview or an unmounted owner must never complete the old hold.'
    }
  ],
  related: [
    {
      slug: 'path-draft',
      relation: 'Builds a polygon from explicit corner clicks instead of recognising a held freehand stroke.'
    },
    {
      slug: 'touch-shortcuts',
      relation: 'Uses stationary fingers for commands; here an extra finger constrains an already recognised shape.'
    }
  ],
  sources: [{ label: 'Paint QuickShape', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Original hold and shape editing', path: 'apps/paint/src/features/quickshape/createQuickShape.ts' },
    { label: 'Original session tests', path: 'apps/paint/src/features/quickshape/createQuickShape.test.ts' },
    { label: 'Hold timer and 4 px slop', path: 'packages/paint-core/src/input.ts' },
    { label: 'Full line, arc, ellipse and polyline fitting', path: 'packages/paint-core/src/shapeFit.ts' },
    { label: 'Full recogniser tests', path: 'packages/paint-core/src/shapeFit.test.ts' }
  ],
  story: async (play) => {
    play.use('pen');
    await play.frame('Draw with the pen, then pause without lifting.');
    await play.moveTo({ x: 0.18, y: 0.6 });
    play.down();
    for (let i = 1; i <= 16; i++) {
      await play.moveTo({ x: 0.18 + i * 0.04, y: 0.6 - i * 0.008 + Math.sin(i * 1.4) * 0.008 }, { durationMs: 35 });
    }
    await play.frame('The loose line is still freehand. Keep the pen down.');
    await play.wait(650);
    await play.frame('After 500 ms at rest, the stroke becomes a straight line.');
    await play.moveTo({ x: 0.74, y: 0.38 }, { durationMs: 250 });
    await play.frame('Continue holding and move to rotate and scale about the start.');
    play.up();
    await play.wait(250);
    await play.moveTo({ x: 0.72, y: 0.53 });
    play.down();
    for (let i = 1; i <= 40; i++) {
      const angle = (i * Math.PI * 2) / 40;
      const wobble = 1 + Math.sin(i * 1.7) * 0.025;
      await play.moveTo(
        { x: 0.5 + Math.cos(angle) * 0.22 * wobble, y: 0.53 + Math.sin(angle) * 0.22 * wobble },
        { durationMs: 28 }
      );
    }
    await play.frame('Close a wobbly loop and stop moving, still pressing.');
    await play.wait(650);
    await play.frame('The loop becomes an ellipse. Shift or another finger makes a circle.');
    play.up();
    await play.wait(650);
  }
});
