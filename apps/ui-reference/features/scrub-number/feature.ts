import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Scrubbable number field',
  summary: 'Drag a number sideways to adjust it, move away for fine control, or tap to type an exact value.',
  aliases: [
    { name: 'Scrubby slider' },
    { name: 'Drag-to-change number' },
    { name: 'Hot text', where: 'After Effects' },
    { name: 'Virtual slider', where: 'Blender' },
    { name: 'Slider spin box', where: 'Krita' }
  ],
  misnomers: [
    'number you can drag',
    'slider inside a text box',
    'drag the label to change value',
    'число которое можно тянуть',
    'ползунок в поле ввода',
    'менять число перетаскиванием'
  ],
  tags: [
    'value-input',
    'workspace',
    'gesture:scrub',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'inspector', name: 'Inspector', role: 'Compact property controls.' },
    { part: 'size', name: 'Logarithmic size', role: 'Doubles in 50 horizontal pixels, with 0.1 px rounding.' },
    { part: 'opacity', name: 'Bounded opacity', role: 'Clamps between zero and one hundred percent.' },
    { part: 'fill', name: 'Value fill', role: 'Shows the fraction of the bounded range.' },
    { part: 'angle', name: 'Wrapping angle', role: 'Continues through zero after 359 degrees.' },
    {
      part: 'saved',
      name: 'Committed value',
      role: 'Stays unchanged during a drag, updates once on release. Shown on the feature page; hidden in previews.'
    },
    {
      part: 'hint',
      name: 'Gesture hint',
      role: 'Explains typing, fine control, acceleration and cancellation. Shown on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'fill',
      when: 'scrub',
      property: 'width',
      change: 'Tracks the rounded value immediately',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Prevent the initial pointerdown default.',
      why: 'A pen press must not place a caret or raise a keyboard before the 3 px horizontal dead zone distinguishes a tap from a drag.'
    },
    {
      rule: 'Keep saved state separate from live preview.',
      why: 'One gesture makes one save. Escape, lost capture and window blur can restore a draft without creating undo entries.'
    },
    {
      rule: 'Apply fine control to incremental movement.',
      why: 'Moving vertically must not rescale all movement already made and jump the value.'
    },
    {
      rule: 'Match every pointer event to its pointerId.',
      why: 'Other fingers and adjacent gallery stories must not change or finish this gesture.'
    },
    {
      rule: 'Guard pending saves and disposal.',
      why: 'A refused or rejected asynchronous save restores the authoritative value; completion after unmount must not write reactive state.'
    },
    {
      rule: 'Round accumulated raw values only for display and commit.',
      why: 'Rounding each movement loses sub-step motion. Strip binary noise so a decimal step does not display 0.30000000000000004.'
    }
  ],
  related: [
    {
      slug: 'marking-menu',
      relation:
        'Also supports pen press-drag-release. A precision ladder is a related numeric variant: vertical rows choose discrete increments, unlike this field’s continuous distance-based fine control. See the article’s related variant.'
    }
  ],
  sources: [
    { label: 'Paint scrub number', href: '/paint', author: 'this workspace' },
    { label: 'PSD layer percentage field', href: '/psd-viewer', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Headless extraction used here', path: 'apps/ui-reference/features/scrub-number/createScrub.ts' },
    { label: 'Paint field and pen interaction', path: 'apps/paint/src/shared/ui/ScrubNumber.tsx' },
    { label: 'Paint interaction tests', path: 'apps/paint/src/shared/ui/ScrubNumber.test.tsx' },
    {
      label: 'Related variant: precision ladder, not extracted',
      path: 'packages/ui-components-examples/breadcrumbs/number-precision-drag-input.tsx'
    }
  ],
  story: async (play) => {
    await play.frame('Inspector: size, bounded opacity and wrapping angle.');
    await play.moveTo({ part: 'size', x: 0.25 });
    play.down();
    await play.moveTo({ part: 'size', x: 0.75 }, { durationMs: 750 });
    await play.frame('Scrub size: the log value grows while Saved stays unchanged.');
    play.up();
    await play.wait(200);
    await play.frame('Release saves the whole drag once.');
    await play.moveTo({ part: 'opacity', x: 0.3 });
    play.down();
    await play.moveTo({ part: 'opacity', x: 0.5, y: -2 }, { durationMs: 600 });
    await play.moveTo({ part: 'opacity', x: 0.8, y: -2 }, { durationMs: 650 });
    await play.frame('Farther above the field, horizontal movement makes smaller changes.');
    play.up();
    await play.drag({ part: 'angle', x: 0.85 }, { from: { part: 'angle', x: 0.25 } });
    await play.frame('Angle passes 360 and wraps around to zero.');
    play.use('pen');
    await play.click('size');
    await play.wait(200);
    await play.frame('A pen tap requests exact text entry. In the live demo it focuses and selects the number.');
  }
});
