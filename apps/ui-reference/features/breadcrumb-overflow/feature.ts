import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Collapsing breadcrumbs',
  summary:
    'A breadcrumb trail moves ancestors into an ellipsis menu when its container gets narrower, and restores them when space returns.',
  aliases: [
    { name: 'Overflow breadcrumbs', where: 'responsive navigation' },
    { name: 'Breadcrumb with ellipsis menu', where: 'design systems' },
    { name: 'Adaptive breadcrumb trail', where: 'responsive layouts' }
  ],
  misnomers: [
    'path with three dots',
    'breadcrumbs disappear into a menu',
    'folders hidden when the box shrinks',
    'путь с троеточием',
    'хлебные крошки прячутся в меню',
    'навигация сжимается по ширине'
  ],
  tags: [
    'navigation',
    'hierarchy',
    'menu',
    'adaptive-content',
    'gesture:resize',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:fade'
  ],
  parts: [
    { part: 'box', name: 'Resizable container', role: 'The available width that drives partitioning.' },
    { part: 'trail', name: 'Breadcrumb trail', role: 'An ordered path with the visible prefix or suffix.' },
    { part: 'crumb', name: 'Visible crumb', role: 'A place in the hierarchy; the current page has aria-current.' },
    { part: 'overflow', name: 'Overflow trigger', role: 'The ellipsis button opens the hidden part of the path.' },
    { part: 'menu', name: 'Ancestor menu', role: 'Shows hidden crumbs in their original order.' },
    { part: 'menu-item', name: 'Hidden crumb', role: 'Choosing a hidden place updates the demo destination.' },
    { part: 'resize', name: 'Resize handle', role: 'Drag horizontally or press arrow keys to change the box width.' },
    { part: 'direction', name: 'Collapse boundary', role: 'Switches between hiding the start and end of the trail.' },
    {
      part: 'status',
      name: 'Destination readout',
      role: 'Reports the chosen place and hidden count on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'menu',
      when: 'open',
      property: 'opacity; transform: translateY',
      change: '0 to 1 opacity, -10% to 0 vertical offset',
      durationMs: 150,
      easing: 'easeOut'
    }
  ],
  pitfalls: [
    {
      rule: 'Reserve space for the ellipsis only when something is hidden.',
      why: 'Always reserving it collapses paths that already fit.'
    },
    {
      rule: 'Measure stable copies of every crumb.',
      why: 'Measuring only the current partition can repeatedly hide and restore the same item at a boundary.'
    },
    {
      rule: 'Include gaps and the overflow button in the fit calculation.',
      why: 'Label widths alone underestimate the space required.'
    },
    {
      rule: 'Define what happens below the minimum visible width.',
      why: 'This implementation preserves the minimum even if it overflows. A production caller can truncate that remaining label.'
    },
    {
      rule: 'Keep hidden crumbs reachable in both collapse directions.',
      why: 'A count alone does not let people navigate to omitted places.'
    }
  ],
  related: [
    {
      slug: 'side-menu',
      relation:
        'Priority+ navigation is a neighbour: low-priority destinations move into a menu, while breadcrumbs preserve hierarchical order. A side menu exposes a separate navigation hierarchy.'
    }
  ],
  sources: [
    {
      label: 'Workspace breadcrumbs and spacer repartition algorithm',
      href: '/packages/ui-components/breadcrumbs/breadcrumbs.tsx',
      author: 'this workspace'
    }
  ],
  implementations: [
    { label: 'Original Breadcrumbs', path: 'packages/ui-components/breadcrumbs/breadcrumbs.tsx' },
    {
      label: 'Headless measured overflow list',
      path: 'apps/ui-reference/features/breadcrumb-overflow/createOverflowList.ts'
    }
  ],
  story: async (play) => {
    await play.wait(400);
    await play.frame('The trail uses the available width; any hidden ancestors sit behind the ellipsis.');
    await play.moveTo('resize');
    await play.down();
    await play.moveTo({ part: 'box', x: 0.48, y: 0.5 }, { durationMs: 700 });
    await play.up();
    await play.wait(250);
    await play.frame('Dragging the edge inward leaves the local destination visible.');
    await play.click('overflow');
    await play.wait(180);
    await play.frame('The ellipsis opens an ordered menu of the hidden ancestors.');
    await play.moveTo('menu-item');
    await play.press('Escape');
    await play.wait(180);
    await play.frame('Escape closes the menu and returns focus to its trigger.');
    await play.moveTo('resize');
    await play.down();
    await play.moveTo({ x: 0.94, y: 0.5 }, { durationMs: 700 });
    await play.up();
    await play.wait(250);
    await play.frame('Widening the box restores the crumbs that fit.');
  }
});
