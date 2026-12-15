import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Peek-and-pick strip',
  summary: 'Press a recent colour, slide to inspect enlarged swatches, and lift inside the strip to pick.',
  aliases: [
    { name: 'Recent colours strip', where: 'Infinite Painter' },
    { name: 'Press-and-slide swatches' },
    { name: 'Scrub-to-preview palette' },
    { name: 'Magnifier swatches' }
  ],
  misnomers: [
    'tiny colours with a big bubble',
    'slide finger over colour history',
    'palette that previews above your finger',
    'полоска последних цветов',
    'цвет увеличивается над пальцем',
    'провести по цветам и отпустить'
  ],
  tags: [
    'selection',
    'value-input',
    'workspace',
    'gesture:press-drag-release',
    'gesture:scrub',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'strip', name: 'History strip', role: 'Twelve equal-width recent colour segments.' },
    { part: 'segment', name: 'Colour segment', role: 'Press to inspect; release inside to choose.' },
    {
      part: 'preview',
      name: 'Floating swatch',
      role: 'An enlarged colour above the pressed segment, clear of the finger.'
    },
    { part: 'current', name: 'Current colour', role: 'Changes on a committed pick, never during preview.' },
    {
      part: 'cancel-zone',
      name: 'Outside area',
      role: 'Leaving the strip clears the preview; lifting here keeps the current colour.'
    }
  ],
  motion: [
    {
      part: 'preview',
      when: 'slide',
      property: 'left, background',
      change: 'Snaps immediately to the segment under the pointer',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Hit-test both axes at release.',
      why: 'Clamping the pointer to an end segment accidentally commits a colour when the user slides off to cancel.'
    },
    {
      rule: 'Commit once, on lift.',
      why: 'Previewing must not change the brush, fill history or create undo entries.'
    },
    {
      rule: 'Keep the preview above the finger and non-interactive.',
      why: 'The finger hides small segments; the enlargement must not intercept input.'
    },
    {
      rule: 'Follow only the initiating pointer.',
      why: 'A second finger or another gallery story must not finish the gesture.'
    },
    {
      rule: 'Merge similar recents after committing.',
      why: 'CIE76 distance below 4 reuses the first existing representative, preserving history capacity for different colours.'
    }
  ],
  related: [
    { slug: 'color-picker', relation: 'Chooses a new colour continuously; this strip recalls an existing one.' },
    { slug: 'preset-grid', relation: 'A larger set of saved choices rather than a narrow recent history.' },
    { slug: 'press-drag-menu', relation: 'Uses the same press, slide and lift grammar for commands.' }
  ],
  sources: [{ label: 'Infinite variant recent colours and smart history', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Headless strip used here', path: 'apps/ui-reference/features/peek-strip/createPeekStrip.ts' },
    { label: 'Self-contained CIE76 deduplication', path: 'apps/ui-reference/features/peek-strip/mergeSimilar.ts' },
    { label: 'Original vertical strip', path: 'apps/paint-lab/src/variants/infinite/RecentColorsStrip.tsx' },
    { label: 'Original recent-colour policy', path: 'apps/paint/src/features/color/mergeSimilar.ts' },
    { label: 'Original sRGB and D65 conversions', path: 'apps/paint/src/features/color/colorModels.ts' }
  ],
  story: async (play) => {
    play.use('touch');
    await play.frame('Twelve recent colours, with the committed colour above.');
    await play.moveTo({ part: 'strip', x: 0.21 });
    play.down();
    await play.wait(250);
    await play.frame('Press: an enlarged swatch appears above the finger.');
    await play.moveTo({ part: 'strip', x: 0.71 }, { durationMs: 1000 });
    await play.frame('Slide: the swatch previews each segment; Current stays unchanged.');
    play.up();
    await play.wait(250);
    await play.frame('Lift inside: pick the colour and move it to the front of history.');
    await play.moveTo({ part: 'strip', x: 0.29 });
    play.down();
    await play.wait(250);
    await play.moveTo('cancel-zone', { durationMs: 700 });
    await play.frame('Slide off: the preview disappears before release.');
    play.up();
    await play.wait(250);
    await play.frame('Lift outside: cancel and retain the committed colour.');
  }
});
