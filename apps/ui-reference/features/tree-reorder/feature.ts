import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Outline drag',
  summary:
    'Drag layers between rows to reorder them, or onto a group to change their parent, with a line or outline showing the destination.',
  aliases: [
    { name: 'Tree reorder', where: 'outline editors' },
    { name: 'Nested sortable', where: 'drag-and-drop libraries' },
    { name: 'Layer-panel drop', where: 'graphics editors' },
    { name: 'Sortable tree', where: 'component libraries' }
  ],
  misnomers: [
    'drag the layers into folders',
    'list where you can drag things inside other things',
    'move a whole folder with its children',
    'перетаскивать слои в папку',
    'дерево со сменой порядка',
    'полоска между слоями при перетаскивании'
  ],
  tags: [
    'hierarchy',
    'selection',
    'workspace',
    'gesture:drag',
    'gesture:sort',
    'gesture:drop-target',
    'gesture:long-press',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'outline', name: 'Outline', role: 'The scrollable hierarchy and its move commands.' },
    {
      part: 'row',
      name: 'Layer row',
      role: 'A drag handle and selectable layer. Groups carry their descendants with them.',
      phrase: 'the layer you grab'
    },
    {
      part: 'disclosure',
      name: 'Disclosure button',
      role: 'Collapses children without starting selection or dragging.'
    },
    {
      part: 'group-children',
      name: 'Child container',
      role: 'Indented list whose group accepts both group and brush tags.'
    },
    {
      part: 'insertion-marker',
      name: 'Drop marker',
      role: 'A thin line means between siblings; an outline around a collapsed group means append inside it.'
    },
    {
      part: 'ghost',
      name: 'Drag ghost',
      role: 'Represents the carried layers with a placeholder and count and follows the pointer without changing the measured layout.'
    },
    {
      part: 'move-commands',
      name: 'Move commands',
      role: 'Feature-page keyboard destinations and a self-drop rejection example; hidden in previews.'
    },
    {
      part: 'status',
      name: 'Move announcement',
      role: 'Feature-page announcement of accepted moves, removal and rejected cyclic destinations.'
    }
  ],
  motion: [
    {
      part: 'ghost',
      when: 'drag',
      property: 'transform: translate',
      change: 'Follows pointer coordinates with the original press offset, without interpolation.',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'row',
      when: 'drop',
      property: 'transform, height',
      change: 'The package animates the changed tree layout over 200 ms.',
      durationMs: 200,
      easing: 'ease'
    },
    {
      part: 'row',
      when: 'touch hold',
      property: 'gesture activation',
      change: 'A stationary 350 ms touch becomes a drag. Moving more than 10 px first yields to scrolling.',
      durationMs: 350,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep the into-group target separate from sibling insertion.',
      why: 'The deepest accepting container wins. The outer quarter of a header still means beside the group; the bottom quarter applies to collapsed groups, while expanded headers lead into their visible child container.'
    },
    {
      rule: 'Reject cycles before removing any source nodes.',
      why: 'A group cannot move into itself or any descendant. The hit tester skips dragged subtrees; the model must also guard programmatic moves.'
    },
    {
      rule: 'Keep native touch scrolling until the hold completes.',
      why: 'Use touch-action: manipulation, not touch-action: none. Pointer cancellation and Escape abandon the gesture.'
    },
    {
      rule: 'Check the tag policy when switching packages.',
      why: 'solid-nest requires every drag tag to appear in accepts. solid-dnd accepts any matching tag and treats an absent or empty accepts list as unrestricted.'
    },
    {
      rule: 'Measure the layout that is actually visible.',
      why: 'The 75% full-width cutoff distinguishes horizontal row markers from vertical markers between cells. Hidden child containers must not be measured.'
    },
    {
      rule: 'Audit package disposal during an active drag.',
      why: 'createDnd currently writes its signals in onCleanup(end), which can trigger Solid 2 owned-scope write errors. The demo does not fork that shared implementation.'
    }
  ],
  related: [
    { slug: 'sortable-list', relation: 'Reorders one sibling list without changing parent.' },
    { slug: 'multi-select', relation: 'Builds a selection that can be moved as one set.' },
    { slug: 'docking', relation: 'Moves workspace panels into splits and tab groups instead of a layer hierarchy.' }
  ],
  sources: [{ label: 'DnD playground', href: '/dnd-playground', author: 'this workspace' }],
  implementations: [
    { label: 'solid-nest component used by the demo', path: 'packages/solid-nest/src/BlockTree.tsx' },
    { label: 'Pointer gestures, touch hold and edge scroll', path: 'packages/solid-nest/src/dnd/createDnd.ts' },
    { label: 'Drop targeting and marker geometry', path: 'packages/solid-nest/src/dnd/findDropTarget.ts' },
    { label: 'Playground selection and collapse UI', path: 'apps/dnd-playground/src/App.tsx' },
    {
      label: 'Browser Atlas native HTML DnD alternative',
      path: 'apps/browser-atlas/src/tree-view/createTreeDragAndDrop.ts'
    },
    { label: 'solid-dnd any-match tag policy', path: 'packages/solid-dnd/src/core/tagConstraints.ts' }
  ],
  story: async (play) => {
    await play.wait(250);
    await play.frame('Artwork (A) is expanded; Archive (R) is collapsed.');
    await play.moveTo('row-paper');
    play.down();
    await play.moveTo({ part: 'row-artwork', x: 0.65, y: 0.05 });
    await play.wait(100);
    await play.frame('A line above Artwork (A) means insert Paper (P) as a sibling.');
    play.up();
    await play.wait(300);
    await play.moveTo('row-paper');
    play.down();
    await play.moveTo({ part: 'row-archive', x: 0.65 });
    await play.wait(100);
    await play.frame('The outline around Archive (R) means put Paper (P) inside the collapsed group.');
    play.up();
    await play.wait(300);
    await play.click({ part: 'disclosure', nth: 1 });
    await play.wait(250);
    await play.frame('Expanding Archive reveals Paper in its new parent.');
    await play.wait(1000);
  }
});
