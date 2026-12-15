import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Bottom sheet',
  summary:
    'A panel rises from the bottom through detents; drag its header, fling to a stop, or scroll its contents at full height.',
  aliases: [
    { name: 'Bottom sheet with detents', where: 'Material; UIKit UISheetPresentationController' },
    { name: 'Drawer', where: 'Vaul' },
    { name: 'Pull-up panel' },
    { name: 'Apple Maps card', where: 'Apple Maps' }
  ],
  misnomers: [
    'panel you pull up from the bottom',
    'card that snaps halfway up',
    'drawer with three heights',
    'панель снизу тянется вверх',
    'карточка как в картах',
    'шторка с несколькими положениями'
  ],
  tags: [
    'overlay',
    'container',
    'gesture:drag',
    'gesture:flick',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:slide',
    'origin:paint'
  ],
  parts: [
    {
      part: 'background',
      name: 'Underlying content',
      role: 'The phone content stays in place behind this persistent, nonmodal sheet.'
    },
    {
      part: 'sheet',
      name: 'Sheet',
      role: 'Bottom-anchored panel with peek, half and full detents.',
      phrase: 'the card coming up from below'
    },
    {
      part: 'grabber',
      name: 'Grabber',
      role: 'Visible grip and keyboard slider for choosing the height.',
      phrase: 'the little grey bar'
    },
    {
      part: 'header',
      name: 'Drag header',
      role: 'The grabber and placeholder heading form a non-scrolling drag target.'
    },
    {
      part: 'content',
      name: 'Scroll region',
      role: 'Upward drags expand first, then scroll. Downward drags consume scroll before lowering the sheet.'
    }
  ],
  motion: [
    {
      part: 'sheet',
      when: 'drag',
      property: 'height',
      change: 'follows vertical pointer displacement, clamped between peek and full',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'sheet',
      when: 'release or keyboard selection',
      property: 'height',
      change:
        'nearest detent, or the next stop in the fling direction above 0.3 px/ms; peek min(72 px, 30%), half 52%, full minus 16 px',
      durationMs: 320,
      easing: 'easeOutQuint'
    }
  ],
  pitfalls: [
    {
      rule: 'Give downward content drags to the sheet only after scrollTop reaches zero.',
      why: 'Otherwise every attempt to scroll back through the list collapses the panel. Consume the scroll distance before applying the remaining drag to the sheet.'
    },
    {
      rule: 'Separate release speed from distance and expire old velocity.',
      why: 'A short fast fling must reach the next stop; a finger held still for more than 80 ms releases to the nearest. Paint allows 4 px slack around resting stops.'
    },
    {
      rule: 'Keep native touch scrolling from cancelling the pointer stream.',
      why: 'This demo uses touch-action: none and direct scrollTop updates for continuous handoff, plus native wheel and keyboard scrolling. It intentionally has no touch scroll inertia.'
    },
    {
      rule: 'Track one pointer id and release resources on disposal.',
      why: 'Other gallery stories and extra fingers must not move this sheet or leave a drag alive after unmount.'
    },
    {
      rule: 'Distinguish persistent sheets from modal sheets.',
      why: 'This example leaves the background available. A modal variant needs a scrim, focus containment, Escape dismissal and focus restoration.'
    }
  ],
  related: [
    { slug: 'side-menu', relation: 'A reveal menu moves the page sideways; this sheet overlays it from below.' },
    { slug: 'docking', relation: 'Docking divides a workspace into persistent panels instead of covering it.' }
  ],
  sources: [{ label: 'Paint: Lego parts tray', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Extracted detent controller', path: 'apps/ui-reference/features/bottom-sheet/createSheet.ts' },
    { label: 'Paint handle and carrying strip', path: 'apps/paint/src/variants/lego/PartsTray.tsx' },
  ],
  story: async (play) => {
    play.use('touch');
    await play.frame('Peek: the grabber and header remain above the bottom edge.');
    await play.drag({ x: 0.5, y: 0.48 }, { from: 'grabber', durationMs: 850 });
    await play.wait(400);
    await play.frame('Half: a slow release picks the nearest detent.');
    await play.drag({ x: 0.5, y: 0.06 }, { from: 'grabber', durationMs: 700 });
    await play.wait(400);
    await play.frame('Full: the sheet leaves a small gap at the top.');
    await play.drag({ x: 0.5, y: 0.28 }, { from: { part: 'content', y: 0.8 }, durationMs: 650 });
    await play.frame('At full height, upward content drags scroll the list.');
    await play.drag({ x: 0.5, y: 0.48 }, { from: { part: 'content', y: 0.2 }, durationMs: 750 });
    await play.frame('Dragging back down consumes the list scroll first.');
    await play.drag({ x: 0.5, y: 0.93 }, { from: 'grabber', durationMs: 800 });
    await play.wait(400);
    await play.frame('The header lowers the sheet to peek again.');
  }
});
