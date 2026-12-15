import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Swipe actions',
  summary: 'Slide a row left to reveal its commands; release past half the action width to leave them open.',
  aliases: [
    { name: 'Swipe to reveal', where: 'iOS Mail' },
    { name: 'Leading/trailing swipe actions', where: 'SwiftUI .swipeActions' },
    { name: 'Swipe-to-delete', where: 'lists with a Delete action' }
  ],
  misnomers: [
    'buttons hidden behind a row',
    'slide the layer sideways to delete',
    'row moves left and buttons appear',
    'сдвинуть строку и показать кнопки',
    'свайп влево чтобы удалить слой',
    'кнопки под строкой'
  ],
  tags: [
    'menu',
    'gesture:swipe',
    'gesture:drag',
    'motion:slide',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'list', name: 'Scroll container', role: 'Vertical drags scroll this bounded list when it overflows.' },
    { part: 'row', name: 'Row', role: 'Clips the foreground and the trailing commands to one layer row.' },
    {
      part: 'foreground',
      name: 'Sliding foreground',
      role: 'Follows a horizontal drag and snaps to closed or fully revealed.'
    },
    {
      part: 'actions',
      name: 'Trailing actions',
      role: 'Lock and Delete sit under the foreground. Only the settled open row exposes them to focus.'
    },
    {
      part: 'visibility',
      name: 'Nested checkbox',
      role: 'A click toggles visibility; a swipe starting here still belongs to the row.'
    },
    { part: 'label', name: 'Layer label', role: 'A swipe may also begin on the label.' },
    {
      part: 'grip',
      name: 'Reorder grip',
      role: 'Overrides the axis decision and moves the row on release. See Sortable list for live gap previews and keyboard sorting.'
    }
  ],
  motion: [
    {
      part: 'foreground',
      when: 'drag',
      property: 'transform: translateX',
      change: '0 to -112px, then 0.3 resistance beyond the actions',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'foreground',
      when: 'release or close',
      property: 'transform: translateX',
      change: 'current position to 0 or -112px',
      durationMs: 180,
      easing: 'easeOut'
    }
  ],
  pitfalls: [
    {
      rule: 'Lock the mode at the first meaningful move.',
      why: 'Changing axes midway steals scrolling or turns a swipe into a reorder. Equal axes count as vertical.'
    },
    {
      rule: 'Own the press even on nested controls.',
      why: 'Filtering out inputs prevents swipes that start on checkboxes. Suppress their click after a drag instead.'
    },
    {
      rule: 'Share one revealed id across the list.',
      why: 'Starting another horizontal swipe closes the previous row, even if the new swipe ultimately snaps closed.'
    },
    {
      rule: 'Keep swipe distance separate from speed.',
      why: 'Paint uses a strict half-width threshold and no velocity test. This demo preserves it; a short fast flick closes.'
    },
    {
      rule: 'Track the initiating pointer and release capture on cancellation and disposal.',
      why: 'Other fingers and concurrent preview stories must not move this row.'
    },
    {
      rule: 'Offer a visible actions button.',
      why: 'Hidden gestures alone are hard to discover and exclude keyboard users.'
    }
  ],
  related: [
    {
      slug: 'sortable-list',
      relation:
        'Reordering by the grip is secondary here; Sortable list covers sorting, drop previews and keyboard moves.'
    },
    {
      slug: 'multi-select',
      relation: 'Checkbox selection and bulk actions can coexist with commands revealed for one row.'
    }
  ],
  sources: [{ label: 'Paint Puck LayersCard', href: '/paint/components', author: 'this workspace' }],
  implementations: [
    { label: 'Layer swipe, scroll and reorder arbitration', path: 'apps/paint-lab/src/variants/puck/LayersCard.tsx' }
  ],
  story: async (play) => {
    play.use('touch');
    await play.frame('Layer rows hide their trailing actions.');
    await play.drag({ part: 'row', x: 0.55 }, { from: { part: 'row', x: 0.65 }, durationMs: 450 });
    await play.wait(250);
    await play.frame('A short swipe snaps closed, even when performed quickly.');
    await play.moveTo({ part: 'row', x: 0.8 });
    play.down();
    await play.moveTo({ part: 'row', x: 0.35 }, { durationMs: 650 });
    await play.frame('The foreground follows the finger, uncovering Lock and Delete.');
    play.up();
    await play.wait(250);
    await play.frame('Past half the 112px action width, release leaves the row open.');
    await play.drag({ part: 'row', nth: 1, x: 0.3 }, { from: { part: 'row', nth: 1, x: 0.8 }, durationMs: 650 });
    await play.wait(250);
    await play.frame('Opening the second row closes the first.');
    await play.click({ part: 'row', nth: 1, x: 0.48 });
    await play.drag({ part: 'list', x: 0.55, y: 0.15 }, { from: { part: 'list', x: 0.55, y: 0.8 }, durationMs: 700 });
    await play.frame('A vertical drag scrolls the list instead of revealing actions.');
  }
});
