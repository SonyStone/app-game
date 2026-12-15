import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Marquee selection',
  summary: 'Drag a rectangle from empty space to select several items, continuing through a scrolling list.',
  aliases: [
    { name: 'Rubber-band selection', where: 'Desktop file managers' },
    { name: 'Box selection', where: 'Canvas editors' },
    { name: 'Drag-select' },
    { name: 'Lasso', where: 'Related freeform variant; a lasso follows an arbitrary path rather than a rectangle' }
  ],
  misnomers: [
    'draw a box around items',
    'select by dragging empty space',
    'selection rectangle',
    'выделить рамкой',
    'резиновая рамка выделения',
    'потянуть пустое место чтобы выбрать несколько'
  ],
  tags: ['selection', 'workspace', 'gesture:drag', 'input:mouse', 'input:pen', 'input:touch', 'input:keyboard'],
  parts: [
    { part: 'viewport', name: 'Scroll viewport', role: 'Clips the content and scrolls near the pointer at its edges.' },
    { part: 'gutter', name: 'Empty start zone', role: 'Starts a box without stealing a row press.' },
    {
      part: 'row',
      name: 'Selectable row',
      role: 'A fixed-height model item. Clicking selects; keyboard activation toggles.'
    },
    { part: 'marquee', name: 'Selection rectangle', role: 'Shows the normalized drag bounds in content coordinates.' },
    {
      part: 'status',
      name: 'Selection count',
      role: 'Reports the number of selected items on the feature page; hidden in previews.'
    },
    { part: 'reset', name: 'Reset', role: 'Clears selection and returns to the first row.' }
  ],
  motion: [
    {
      part: 'marquee',
      when: 'drag',
      property: 'left, top, width, height',
      change: 'Follows pointer immediately after 4 px; edge scrolling recomputes content bounds.',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Hit the model rather than mounted row elements.',
      why: 'Virtual rows outside the viewport still belong to a selection extended by scrolling.'
    },
    {
      rule: 'Snapshot selection at press time.',
      why: 'Repeated movement through the same rows must not toggle them on and off.'
    },
    {
      rule: 'Separate a selection start from an item move.',
      why: 'A selected row may already own a drag. The demo reserves the gutter; map editors may allow unselected ground shapes as start zones.'
    },
    {
      rule: 'Keep touch scrolling native.',
      why: 'Starting a rectangle on every touch press steals the list scroll gesture. Taps remain available for selection.'
    },
    {
      rule: 'Restore on Escape and swallow the release click.',
      why: 'Cancellation must restore the exact press snapshot, and the final click must not replace the box result.'
    },
    {
      rule: 'Release resources without reactive disposal writes.',
      why: 'A gallery preview must cancel animation frames and capture without writing state after its owner is disposed.'
    }
  ],
  related: [
    {
      slug: 'multi-select',
      relation:
        'Defines selection sets and keyboard/modifier operations. Marquee selection supplies the set hit by a drag.'
    },
    { slug: 'transform-box', relation: 'Manipulates already selected objects instead of choosing them.' },
    {
      slug: 'marching-ants',
      relation: 'Image editors select pixels with the same drag and outline the result with marching ants.'
    }
  ],
  sources: [
    { label: 'Browser Atlas virtual tree', href: '/browser-atlas', author: 'this workspace' },
    { label: 'SVG editor spatial selection', href: '/solid-svg-editor', author: 'this workspace' },
    { label: 'Tanki map ground selection', href: '/tanki', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Headless marquee extraction', path: 'apps/ui-reference/features/marquee-selection/createMarquee.ts' },
    { label: 'Virtual tree marquee', path: 'apps/browser-atlas/src/tree-view/createTreeMarqueeSelection.ts' },
    {
      label: 'Spatial intersects and contains tests',
      path: 'apps/solid-svg-editor/src/features/selection/selection-geometry.ts'
    },
  ],
  story: async (play) => {
    await play.frame('The empty left gutter starts a box; rows remain clickable.');
    await play.moveTo({ part: 'viewport', x: 0.02, y: 0.08 });
    play.down();
    await play.moveTo({ part: 'viewport', x: 0.8, y: 0.48 }, { durationMs: 650 });
    await play.frame('The rectangle selects every model row it crosses.');
    play.up();
    play.keys('Shift');
    await play.moveTo({ part: 'viewport', x: 0.02, y: 0.6 });
    play.down();
    await play.moveTo({ part: 'viewport', x: 0.8, y: 0.76 }, { durationMs: 600 });
    await play.frame('Shift adds more rows to the selection held at press time.');
    play.up();
    play.keys('Meta');
    await play.moveTo({ part: 'viewport', x: 0.02, y: 0.08 });
    play.down();
    await play.moveTo({ part: 'viewport', x: 0.75, y: 0.25 }, { durationMs: 600 });
    await play.frame('Cmd toggles the crossed rows against the original selection.');
    play.up();
    play.keys();
    await play.moveTo({ part: 'viewport', x: 0.02, y: 0.35 });
    play.down();
    await play.moveTo({ part: 'viewport', x: 0.8, y: 0.98 }, { durationMs: 600 });
    await play.wait(750);
    await play.frame('Holding near the bottom scrolls, extending selection into later rows.');
    play.up();
    await play.wait(300);
  }
});
