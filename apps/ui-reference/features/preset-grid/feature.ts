import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Preset grid',
  summary: 'Press a value, slide through a grid of presets and lift to choose, with live values between the dots.',
  aliases: [
    { name: 'Brush size palette', where: 'Clip Studio Paint' },
    { name: 'Size presets', where: 'Painting applications' },
    { name: 'Quick value picker' },
    { name: 'Press-and-slide value popup', where: 'Paint tile cluster' }
  ],
  misnomers: [
    'number button with dots',
    'popup of brush sizes',
    'slide between size buttons',
    'сетка размеров кисти',
    'число с всплывающими точками',
    'нажать и выбрать размер'
  ],
  tags: [
    'value-input',
    'workspace',
    'overlay',
    'gesture:press-drag-release',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:pen-hover',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'value', name: 'Value button', role: 'Shows the previewed number and opens the grid.' },
    {
      part: 'grid',
      name: 'Preset popup',
      role: 'Seven columns placed left of the hand, with the current row level with the press.'
    },
    {
      part: 'preset',
      name: 'Preset cell',
      role: 'Its middle 40% gives an exact preset. Its edges give intermediate values.'
    },
    { part: 'preview', name: 'Live preview', role: 'The dot follows every pointed value before it is committed.' },
    {
      part: 'saved',
      name: 'Committed value',
      role: 'Updates only after a successful pick. Shown on the feature page; hidden in previews.'
    },
    { part: 'workspace', name: 'Workspace', role: 'Presses outside the popup dismiss it without passing through.' }
  ],
  motion: [
    {
      part: 'preview',
      when: 'point',
      property: 'width, height',
      change: 'Follow the live value immediately',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Snapshot the value on opening.',
      why: 'Live previews must never replace the value used by Escape and off-grid release to restore the session.'
    },
    {
      rule: 'Keep a central exact zone.',
      why: 'A continuously interpolated grid makes ordinary preset selection unnecessarily precise.'
    },
    {
      rule: 'Interpolate geometrically for brush sizes.',
      why: 'Equal pointer distances should give equal ratios; the two edges meet at the geometric mean.'
    },
    {
      rule: 'Consume outside presses and their clicks.',
      why: 'Dismissing a value picker must not leave a mark on the canvas underneath.'
    },
    {
      rule: 'Track the initiating pointer.',
      why: 'A second finger or another demo must not preview or finish an active gesture.'
    },
    {
      rule: 'Fit the popup before choosing.',
      why: 'Clamping preserves visibility but can shift the current row away from the pointer near an edge.'
    }
  ],
  related: [
    {
      slug: 'press-drag-menu',
      relation: 'Uses the same press-slide-release gesture for discrete commands rather than interpolated values.'
    },
    { slug: 'scrub-number', relation: 'Adjusts a number by drag distance rather than pointing into a preset palette.' }
  ],
  sources: [{ label: 'Paint brush size and tile-cluster value popups', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Headless state machine', path: 'apps/ui-reference/features/preset-grid/createPresetGrid.ts' },
    { label: 'Headless geometry', path: 'apps/ui-reference/features/preset-grid/gridGeometry.ts' },
    { label: 'Brush grid geometry', path: 'apps/paint/src/features/brush-size/sizeGrid.ts' },
    { label: 'Brush interactions', path: 'apps/paint/src/features/brush-size/BrushSizeGrid.tsx' },
    { label: 'General numeric grid', path: 'apps/paint-lab/legacy/tile-cluster/ValueButton.tsx' },
    { label: 'Popup gesture', path: 'apps/paint-lab/legacy/tile-cluster/createPickPopup.ts' }
  ],
  story: async (play) => {
    play.use('pen');
    await play.frame('The number button and preview dot start at the saved size.');
    await play.moveTo('value');
    play.down();
    await play.moveTo({ part: 'preset', nth: 10 }, { durationMs: 650 });
    await play.frame('Press and slide: the dot previews 32 while Saved stays unchanged.');
    play.up();
    await play.wait(200);
    await play.frame('Lift inside the grid to commit 32.');
    await play.click('value');
    await play.frame('A tap keeps the popup open for a second tap.');
    await play.click({ part: 'preset', nth: 12 });
    await play.wait(200);
    await play.moveTo('value');
    play.down();
    await play.moveTo({ part: 'preset', nth: 10, x: 1 }, { durationMs: 650 });
    await play.frame('Between 32 and 40, geometric interpolation previews 36.');
    await play.moveTo({ part: 'workspace', x: 0.15, y: 0.92 }, { durationMs: 500 });
    play.up();
    await play.wait(200);
    await play.frame('Lift off the grid to restore the saved size of 50.');
  }
});
