import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Anchored popover',
  summary:
    'A card follows its anchor, flips when space runs out, and shifts while its arrow stays clear of rounded corners.',
  aliases: [
    { name: 'Popover with arrow', where: 'web UI' },
    { name: 'Callout', where: 'design systems' },
    { name: 'Flyout panel', where: 'desktop interfaces' },
    { name: 'Popover positioning', where: 'Floating UI and CSS anchor positioning' }
  ],
  misnomers: [
    'popup pointing at a button',
    'bubble that flips at the edge',
    'floating card with a triangle',
    'окошко со стрелкой к кнопке',
    'панель которая переворачивается у края',
    'всплывающая карточка рядом с кнопкой'
  ],
  tags: [
    'overlay',
    'panels',
    'gesture:drag',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'viewport', name: 'Placement boundary', role: 'Local viewport with an 8 px inner safety margin.' },
    { part: 'anchor', name: 'Anchor', role: 'The reference rectangle; its button toggles the card.' },
    {
      part: 'grip',
      name: 'Drag grip',
      role: 'Moves the anchor without activating its button; arrow keys also move it.'
    },
    {
      part: 'card',
      name: 'Popover card',
      role: 'Measured panel centered on the anchor, flipped and shifted inside the boundary.'
    },
    {
      part: 'arrow',
      name: 'Arrow',
      role: 'Points toward the anchor center until its 16 px base reaches the 12 px rounded corner.'
    },
    { part: 'side', name: 'Preferred side', role: 'Chooses the first side to try; its opposite is the fallback.' }
  ],
  motion: [
    {
      part: 'card',
      when: 'drag or resize',
      property: 'left, top',
      change: 'Immediate placement, with no interpolation across the anchor on a flip',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'arrow',
      when: 'card shifts',
      property: 'left or top',
      change: 'Tracks anchor center, clamped at radius + half the arrow base',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Measure in one coordinate system.',
      why: 'Viewport client rectangles and container-relative CSS coordinates cannot be mixed without subtracting the container origin.'
    },
    {
      rule: 'Update for movement as well as size.',
      why: 'ResizeObserver sees size, not scrolling or transforms. A portalled card needs scroll and anchor-movement updates too.'
    },
    {
      rule: 'Clamp the arrow after shifting the card.',
      why: 'A centered arrow points at the wrong place after a shift; an unclamped arrow cuts into a rounded corner.'
    },
    {
      rule: 'Define the no-fit fallback.',
      why: 'The helper chooses the roomier side, keeps ties on the preferred side, then shifts. A card may overlap the anchor when neither side fits.'
    },
    {
      rule: 'Constrain oversized cards before placing them.',
      why: 'Geometry cannot fit an object larger than its viewport. This helper pins it at the near edge; callers must cap its size and provide scrolling.'
    }
  ],
  related: [
    {
      slug: 'hover-hints',
      relation: 'Tooltips can use the same placement geometry but have different opening and focus rules.'
    },
    {
      slug: 'safe-triangle',
      relation: 'Keeps a submenu open as the pointer crosses toward a panel beside its anchor.'
    },
    { slug: 'bottom-sheet', relation: 'Attaches to a screen edge instead of pointing to a specific anchor.' }
  ],
  sources: [
    { label: 'Paint anchored panels', href: '/paint', author: 'this workspace' },
    {
      label: 'MDN position-anchor',
      href: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-anchor'
    },
    {
      label: 'MDN position-try',
      href: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-try'
    }
  ],
  implementations: [
    { label: 'Headless placement used here', path: 'apps/ui-reference/features/anchored-popover/placePopover.ts' },
    { label: 'Procreate arrow and width fitting', path: 'apps/paint-lab/src/variants/procreate/placePopover.ts' },
    { label: 'Procreate resize and scrolling content', path: 'apps/paint-lab/src/variants/procreate/Popover.tsx' },
    { label: 'Infinite below and beside positioning', path: 'apps/paint-lab/src/variants/infinite/Anchored.tsx' },
    { label: 'Shape toolbar below/above fallback', path: 'apps/paint/src/shared/ui/placeBeside.ts' }
  ],
  story: async (play) => {
    await play.frame('The card prefers below the anchor, with a centered arrow.');
    await play.drag({ part: 'viewport', x: 0.5, y: 0.02 }, { from: 'grip', durationMs: 700 });
    await play.frame('At the top edge, below still fits.');
    await play.drag({ part: 'viewport', x: 0.01, y: 0.42 }, { from: 'grip', durationMs: 700 });
    await play.frame('At the left edge, the card shifts inward and the arrow stops before the corner.');
    await play.drag({ part: 'viewport', x: 0.98, y: 0.42 }, { from: 'grip', durationMs: 700 });
    await play.frame('At the right edge, the arrow slides toward the other rounded corner.');
    await play.drag({ part: 'viewport', x: 0.5, y: 0.98 }, { from: 'grip', durationMs: 700 });
    await play.frame('At the bottom edge, the card flips above the anchor.');
    await play.drag({ part: 'viewport', x: 0.01, y: 0.98 }, { from: 'grip', durationMs: 700 });
    await play.frame('In the bottom-left corner, flipping, shifting and arrow clamping work together.');
    await play.wait(500);
    await play.drag({ part: 'viewport', x: 0.4, y: 0.4 }, { from: 'grip', durationMs: 650 });
  }
});
