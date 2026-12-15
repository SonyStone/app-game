import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Multi-select',
  summary: 'Choose files with toggles or an anchored rectangle, then drag a selected member to move the group.',
  aliases: [
    { name: 'Range select', where: 'lists and grids' },
    { name: 'Extended selection', where: 'desktop interfaces' },
    { name: 'Ctrl/Shift-click selection', where: 'file managers' },
    { name: 'Selection drag', where: 'editors' }
  ],
  misnomers: [
    'click several things and drag them together',
    'select a rectangle of files with shift',
    'keep the first corner and change the last',
    'выделить несколько файлов',
    'перетащить всё выделенное',
    'выделение с шифтом'
  ],
  tags: [
    'selection',
    'workspace',
    'gesture:tap',
    'gesture:drag',
    'gesture:drop-target',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'grid', name: 'File grid', role: 'Three columns determine the rectangular range geometry.' },
    { part: 'file-', name: 'File tile', role: 'Selectable button; a dot marks the fixed range anchor.' },
    { part: 'select-mode', name: 'Select mode', role: 'Toggle individual files with taps instead of Cmd/Ctrl.' },
    { part: 'range-mode', name: 'Range mode', role: 'Extend from the anchor without holding Shift.' },
    { part: 'folder', name: 'Target folder', role: 'Accepts a dragged cohort, or moves the selection when activated.' },
    {
      part: 'ghost',
      name: 'Stacked drag ghost',
      role: 'One file follows the pointer with a count of additional files.'
    },
    {
      part: 'status',
      name: 'Selection status',
      role: 'Announces selected and moved counts on the feature page; hidden in previews.'
    },
    { part: 'reset', name: 'Reset', role: 'Restores the initial files and selection mode.' }
  ],
  motion: [
    {
      part: 'ghost',
      when: 'drag',
      property: 'transform: translate',
      change: 'tracks above the pointer, 65 px up and 12 px right, clamped inside the demo',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Freeze selection intent at pointerdown.',
      why: 'Modifiers can change before pointerup; selected-member drags need the original cohort.'
    },
    {
      rule: 'Keep the anchor fixed during range selection.',
      why: 'Moving it would make a second Shift-click jump to a different rectangle.'
    },
    { rule: 'Use the actual grid column count.', why: 'A linear slice includes files outside the intended rectangle.' },
    {
      rule: 'Offer selection controls and a move command.',
      why: 'Touch, pen and keyboard users must not depend on modifier dragging.'
    }
  ],
  related: [
    { slug: 'sortable-list', relation: 'Reorders items; multi-select determines which items travel together.' },
    { slug: 'tree-reorder', relation: 'Adds hierarchical drop rules to selection and dragging.' }
  ],
  sources: [
    { label: 'solid-dnd selection and drag composition', href: '/solid-dnd-playground', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Selection modes and rectangular ranges', path: 'packages/solid-dnd/src/core/selectionModes.ts' },
    { label: 'Selection and stable anchor', path: 'packages/solid-dnd/src/primitives/createSelection.ts' },
    { label: 'Default dragged cohort', path: 'packages/solid-dnd/src/composites/createDnd.ts' },
    {
      label: 'Stacked ghost and extra count',
      path: 'apps/solid-dnd-playground/src/components/SortableOverlayItem.tsx'
    },
  ],
  story: async (play) => {
    await play.frame('Nine files. Plain presses replace the selection.');
    await play.click('file-A');
    play.keys('Shift');
    await play.click('file-E');
    await play.frame('Shift-click selects the rectangle A, B, D, E from anchor A.');
    await play.click('file-H');
    await play.frame('The far corner moves to H; anchor A stays fixed.');
    await play.click('file-E');
    play.keys();
    play.use('touch');
    await play.click('select-mode');
    await play.click('file-I');
    await play.frame('Select mode adds I independently, like Cmd/Ctrl-click.');
    await play.click('select-mode');
    play.use('mouse');
    await play.moveTo('file-A');
    play.down();
    await play.moveTo({ part: 'folder', x: 0.4 }, { durationMs: 1000 });
    await play.wait(180);
    await play.frame('Dragging A carries its captured group: one ghost and +4 more.');
    play.up();
    await play.wait(250);
    await play.frame('Five files land in Folder. The remaining four stay in the grid.');
    await play.wait(700);
  }
});
