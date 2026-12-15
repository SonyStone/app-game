import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Sortable list',
  summary:
    'Drag a row or grid card to reorder it; a floating copy follows the pointer while neighbours slide around a gap at the proposed position.',
  aliases: [
    { name: 'Reorderable list', where: 'ordered collections' },
    { name: 'Drag to reorder', where: 'interaction descriptions' },
    { name: 'Sortable grid', where: 'wrapped card collections' }
  ],
  misnomers: [
    'list where you drag things up and down',
    'cards that move aside when you drag one',
    'change the order by grabbing the dots',
    'список где можно менять порядок перетаскиванием',
    'карточки раздвигаются пока тащишь одну',
    'перетащить строчку выше или ниже'
  ],
  tags: [
    'layout',
    'customizable',
    'gesture:drag',
    'gesture:sort',
    'gesture:drop-target',
    'input:mouse',
    'input:touch',
    'input:pen',
    'motion:flip',
    'motion:push-apart'
  ],
  parts: [
    {
      part: 'collection',
      name: 'Sortable collection',
      role: 'Ordered rows or a two-column grid. Its bounds determine whether a drop is valid.',
      phrase: 'the box holding the rows'
    },
    {
      part: 'item-',
      name: 'Sortable item',
      role: 'A stable keyed row or card; pressing and moving 5 px starts a drag.',
      phrase: 'the thing you move'
    },
    {
      part: 'grip',
      name: 'Drag grip',
      role: 'A visual cue; the whole row is draggable so the hit area is larger than these dots.',
      phrase: 'the dots you grab'
    },
    {
      part: 'gap',
      name: 'Insertion gap',
      role: 'A measured placeholder occupies the proposed destination while the source is removed from the display order.',
      phrase: 'the empty dashed slot'
    },
    {
      part: 'overlay',
      name: 'Drag overlay',
      role: 'A floating copy keeps the grab offset captured at activation; its centre probes the insertion position.',
      phrase: 'the row stuck to the cursor'
    },
    { part: 'grid-mode', name: 'Layout switch', role: 'Switches between a linear list and a two-column sortable grid.' }
  ],
  motion: [
    {
      part: 'item-',
      when: 'insertion changes and drop',
      property: 'transform: translate',
      change: 'neighbours glide from their previous positions to the new layout using FLIP',
      durationMs: 200,
      easing: 'easeOutQuint'
    },
    {
      part: 'overlay',
      when: 'drag',
      property: 'left, top',
      change: 'tracks the pointer with the activation grab offset, without a transition',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Probe with the overlay centre.',
      why: 'Using the pointer tip makes the result depend on which edge the user grabbed.'
    },
    {
      rule: 'Use gap midpoints for a list and live cell rectangles for a grid.',
      why: 'List append starts past the final trailing edge. A grid uses the nearest cell half, and a gap changes where those cells actually sit.'
    },
    {
      rule: 'Separate display order from saved order.',
      why: 'The gap sentinel previews placement; only onDrop commits the item order. Cancel must preserve it.'
    },
    {
      rule: 'Keep pointer capture off the removable source.',
      why: 'The package transfers capture to a hidden proxy before the display list removes the source node.'
    },
    {
      rule: 'Defer insertion changes during FLIP and recheck afterwards.',
      why: 'Measuring moving neighbours on each event makes the gap chase its own animation; the latest swallowed move still needs applying.'
    },
    {
      rule: 'Provide keyboard reorder and scrolling support before using this for a long production list.',
      why: 'Keyboard reorder is missing, and the auto-scroll export is commented out in solid-dnd/src/index.ts.'
    }
  ],
  related: [
    { slug: 'multi-select', relation: 'Selects several items and can carry them together; this entry moves one item.' },
    { slug: 'tree-reorder', relation: 'Also changes parent and depth; this collection stays flat.' },
    {
      slug: 'lego-board',
      relation: 'Places widgets in two-dimensional slots; sortable grids preserve a single ordered sequence.'
    }
  ],
  sources: [{ label: 'Sortable overlay playground', href: '/solid-dnd/sortable-overlay', author: 'this workspace' }],
  implementations: [
    {
      label: 'Demo origin: sortable overlay layouts',
      path: 'apps/solid-dnd-playground/src/demos/SortableOverlayDemo.tsx'
    },
    {
      label: 'Playground overlay with stacked multi-selection ghost',
      path: 'apps/solid-dnd-playground/src/components/SortableOverlayItem.tsx'
    },
    {
      label: 'Controller: overlay centre, FLIP and deferred moves',
      path: 'packages/solid-dnd/src/composites/createDnd.ts'
    },
    { label: 'Linear insertion at gap midpoints', path: 'packages/solid-dnd/src/core/listInsertion.ts' },
    { label: 'Grid insertion from live rectangles', path: 'packages/solid-dnd/src/core/gridInsertion.ts' },
    { label: 'Display order and gap sentinel', path: 'packages/solid-dnd/src/core/displayList.ts' },
    { label: 'Overlay grab offset', path: 'packages/solid-dnd/src/primitives/createDragOverlay.ts' },
    { label: 'Pointer sensor and proxy capture', path: 'packages/solid-dnd/src/primitives/createDragSensor.tsx' }
  ],
  story: async (play) => {
    await play.frame('Four rows in their original order. Each row is a drag target.');
    await play.moveTo('item-Alpha');
    play.down();
    await play.moveTo({ part: 'collection', y: 0.96 }, { durationMs: 1000 });
    await play.wait(450);
    await play.frame('Alpha floats under the pointer; the dashed gap marks the end of the list.');
    play.up();
    await play.wait(350);
    await play.frame('Released: Alpha is last and the new order is committed.');
    await play.click('grid-mode');
    await play.wait(250);
    await play.frame('Grid mode wraps the same order into two columns.');
    await play.moveTo('item-Alpha');
    play.down();
    await play.moveTo({ part: 'item-Bravo', x: 0.42 }, { durationMs: 900 });
    await play.wait(450);
    await play.frame('Dragging into the left half of the first cell opens a gap before Bravo.');
    play.up();
    await play.wait(350);
    await play.frame('Released: Alpha leads the grid.');
  }
});
