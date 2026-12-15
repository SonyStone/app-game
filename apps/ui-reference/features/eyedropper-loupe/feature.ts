import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Eyedropper loupe',
  summary:
    'A sampling ring follows the pointer, magnifying pixels and comparing the candidate colour with the current one before release.',
  aliases: [
    { name: 'Colour picker loupe', where: 'Procreate' },
    { name: 'Eyedropper magnifier' },
    { name: 'Sampling ring', where: 'Photoshop' },
    { name: 'Pixel magnifier' }
  ],
  misnomers: [
    'circle showing the colour under my finger',
    'zoom bubble for picking a pixel',
    'half old half new colour ring',
    'лупа пипетки',
    'кружок с цветом под пальцем',
    'увеличение пикселей при выборе цвета'
  ],
  tags: [
    'overlay',
    'workspace',
    'canvas',
    'value-input',
    'gesture:press-drag-release',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:pen-hover',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    {
      part: 'tool',
      name: 'Armed eyedropper',
      role: 'Enables sampling on contact; Alt-press works even when disarmed.'
    },
    { part: 'canvas', name: 'Sample canvas', role: 'GPU dab strokes on opaque paper to sample.' },
    {
      part: 'loupe',
      name: 'Comparison ring',
      role: 'Follows a pen or mouse; sits above a finger, then flips beside it at the top edge.'
    },
    {
      part: 'sampled',
      name: 'Candidate colour',
      role: 'The upper half previews the sample; the lower half keeps the current colour.'
    },
    { part: 'magnifier', name: 'Pixel magnifier', role: 'Enlarges an 11 CSS-pixel neighbourhood without smoothing.' },
    { part: 'marker', name: 'Sample marker', role: 'Outlines the central sampled pixel.' },
    {
      part: 'current',
      name: 'Current-colour swatch',
      role: 'Changes only after a successful contact release over ink or paper.'
    },
    {
      part: 'status',
      name: 'Pick announcement',
      role: 'Reports committed colour changes without announcing every hover move.'
    }
  ],
  motion: [
    {
      part: 'loupe',
      when: 'move',
      property: 'left, top',
      change: 'Tracks the latest pointer immediately; touch flips beside the point near the top.',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Preview on hover, apply only on release.',
      why: 'A hovering pen must not change the current drawing colour.'
    },
    {
      rule: 'Offset the ring for fingers.',
      why: 'A centered ring is hidden by the fingertip; near the top it needs a side placement.'
    },
    { rule: 'Cancel without sampling at full detail.', why: 'Pointer cancellation is not an intentional choice.' },
    {
      rule: 'Coalesce live requests and reject stale results.',
      why: 'Slow samples must not overwrite a newer point or write after disposal.'
    },
    {
      rule: 'Draw transparency as a checkerboard.',
      why: 'No paint differs from white and must not replace the current colour.'
    }
  ],
  related: [
    { slug: 'color-picker', relation: 'Chooses a colour from controls; the loupe samples existing canvas content.' },
    { slug: 'color-wheel', relation: 'Constructs colours by hue and gamut rather than reading pixels.' }
  ],
  sources: [{ label: 'Paint canvas colour picker', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Original comparison ring', path: 'apps/paint/src/features/color/ColorPickerLoupe.tsx' },
    { label: 'Original sampling lifecycle', path: 'apps/paint/src/features/color/createCanvasColorPicker.ts' },
    { label: 'Original picker tests', path: 'apps/paint/src/features/color/createCanvasColorPicker.test.ts' }
  ],
  story: async (play) => {
    play.use('pen', { hover: true });
    await play.moveTo({ part: 'canvas', x: 0.3, y: 0.58 });
    await play.wait(250);
    await play.frame('Pen hover previews red above the unchanged current colour.');
    play.down();
    await play.moveTo({ part: 'canvas', x: 0.62, y: 0.215 });
    await play.wait(180);
    await play.frame('Drag onto the blue edge. The hole magnifies its pixels around the sample square.');
    play.up();
    await play.wait(250);
    await play.frame('Release commits blue to the current-colour swatch.');
    play.use('touch');
    await play.moveTo({ part: 'canvas', x: 0.45, y: 0.85 });
    play.down();
    await play.wait(250);
    await play.frame('A finger samples with the ring above the contact.');
    await play.moveTo({ part: 'canvas', x: 0.75, y: 0.17 });
    await play.wait(180);
    await play.frame('Near the top edge the ring flips beside the finger.');
    play.up();
    await play.wait(350);
    await play.frame('Lift to pick the ochre pixel. The ring disappears.');
  }
});
