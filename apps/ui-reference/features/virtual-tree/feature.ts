import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Virtualised tree',
  summary:
    'Explore thousands of nested rows while only a small viewport window is mounted, with expansion, variable heights and keyboard selection.',
  aliases: [
    { name: 'Virtual tree view', where: 'UI libraries' },
    { name: 'Windowed outline', where: 'Outline editors' },
    { name: 'Hierarchical explorer', where: 'Workspace navigation' },
    { name: 'File tree', where: 'VS Code explorer' },
    { name: 'Virtual scroller', where: 'Scrolling lists; not necessarily hierarchical' }
  ],
  misnomers: [
    'a huge folder list that does not lag',
    'only draw the files I can see',
    'tree with recycled rows',
    'тысячи папок без тормозов',
    'дерево рисует только видимые строки'
  ],
  tags: [
    'hierarchy',
    'navigation',
    'selection',
    'container',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    {
      part: 'counter',
      name: 'Rendered-row counter',
      role: 'Feature-page readout of how few DOM rows represent 3,240 logical rows; hidden in previews.'
    },
    { part: 'viewport', name: 'Scrollport', role: 'Clips the window and provides the full-height native scrollbar.' },
    {
      part: 'row',
      name: 'Tree row',
      role: 'One own-height item, positioned at its logical offset; some rows have a second line.'
    },
    { part: 'disclosure', name: 'Disclosure', role: 'Opens or closes the branch without selecting its descendants.' }
  ],
  motion: [
    {
      part: 'row',
      when: 'scroll or expand',
      property: 'top, mounted rows',
      change: 'Rows enter and leave the viewport window immediately; expansion recomputes logical offsets.',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep item objects stable, not just their IDs.',
      why: 'Browser Atlas reconciles by ID; the package caches recursive nodes and measurements by item identity and scrollTo needs the same object.'
    },
    {
      rule: 'Measure own rows separately from their descendants.',
      why: 'Using branch height as row height double-counts children and corrupts offsets.'
    },
    {
      rule: 'Navigate the logical expanded order.',
      why: 'DOM siblings contain only the window; the next keyboard destination might not be mounted yet. Scroll before focusing.'
    },
    {
      rule: 'Disable native scroll anchoring when using measured compensation.',
      why: 'createDynamicHeight already adjusts scrollTop when measured regions above the viewport change.'
    },
    {
      rule: 'Do not confuse DOM virtualisation with lazy data loading.',
      why: 'The package builds recursive nodes and lays out the expanded hierarchy; the demo keeps all 3,240 data objects in memory.'
    }
  ],
  related: [
    { slug: 'tree-reorder', relation: 'Moves hierarchy members; virtualisation controls how many rows are mounted.' },
    {
      slug: 'marquee-selection',
      relation: 'Selects a spatial region; this tree uses stable IDs and visible-order ranges.'
    }
  ],
  sources: [
    {
      label: 'Recursive virtualiser',
      href: '/packages/solid-virtual/src/createVirtualNestedList.ts',
      author: 'this workspace'
    },
    {
      label: 'Browser Atlas tree controls',
      href: '/apps/browser-atlas/src/tree-view/createTreeKeyboardNavigation.ts',
      author: 'this workspace'
    }
  ],
  implementations: [
    { label: 'Recursive layout and identity cache', path: 'packages/solid-virtual/src/createVirtualNestedList.ts' },
    { label: 'Measured height and scroll compensation', path: 'packages/solid-virtual/src/createDynamicHeight.ts' },
    {
      label: 'Browser Atlas keyboard source',
      path: 'apps/browser-atlas/src/tree-view/createTreeKeyboardNavigation.ts'
    },
    { label: 'Browser Atlas selection source', path: 'apps/browser-atlas/src/tree-view/createTreeSelection.ts' },
    { label: 'Extracted navigation', path: 'apps/ui-reference/features/virtual-tree/createTreeKeyboardNavigation.ts' },
    { label: 'Extracted selection', path: 'apps/ui-reference/features/virtual-tree/createTreeSelection.ts' }
  ],
  story: async (play) => {
    await play.wait(300);
    await play.frame('3,240 logical rows, with only a small window mounted. Module 001 is open.');
    await play.moveTo({ part: 'viewport', x: 0.7, y: 0.6 });
    await play.wheel(720, { steps: 18 });
    await play.wait(400);
    await play.frame('Scroll past the taller files. The rendered count stays small.');
    await play.wheel(-10000, { steps: 12 });
    await play.wait(400);
    await play.click({ part: 'disclosure', nth: 0 });
    await play.wait(300);
    await play.frame('Collapse Module 001: its children leave the logical layout.');
    await play.click({ part: 'disclosure', nth: 1 });
    await play.wait(350);
    await play.frame('Expand Module 002: its files enter the window, without mounting thousands of rows.');
    await play.click({ part: 'row', nth: 2 });
    play.keys('Shift');
    await play.click({ part: 'row', nth: 3 });
    play.keys();
    await play.wait(400);
    await play.frame('Shift-click extends a stable-ID selection across adjacent files.');
  }
});
