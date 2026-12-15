import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Docking panels',
  summary:
    'Panels sit in tabbed groups that tile the workspace; dragging a tab onto another group’s edge, centre or tab strip shows where it will land and docks it there on release, and the sashes between groups resize them.',
  aliases: [
    { name: 'Dock layout' },
    { name: 'Dockable panels' },
    { name: 'Tiling panels' },
    { name: 'Split view', where: 'macOS, iPadOS; usually only two panes' },
    { name: 'Split panes' },
    { name: 'Workspace layout' },
    { name: 'Workspace', where: 'Photoshop, Illustrator' },
    { name: 'Tool windows', where: 'Visual Studio, JetBrains IDEs' },
    { name: 'Editor groups', where: 'VS Code' },
    { name: 'Areas', where: 'Blender; split by dragging a corner instead of a tab' },
    { name: 'Dockview', where: 'the dockview library' },
    { name: 'Golden Layout', where: 'the golden-layout library' },
    { name: 'FlexLayout', where: 'the caplin/FlexLayout library' },
    { name: 'Docking guides / docking compass', where: 'Visual Studio; drop only over guide squares' }
  ],
  misnomers: [
    'panels you can drag around and snap to the sides',
    'windows that stick together like in Photoshop',
    'drag a tab out to split the screen',
    'IDE layout with movable panels',
    'split screen where tabs can be rearranged',
    'resizable panes with tabs',
    'панели, которые можно перетаскивать и прилеплять к краям',
    'как в фотошопе: окошки прилипают друг к другу',
    'утащить вкладку и разделить экран',
    'докинг панелей'
  ],
  tags: [
    'layout',
    'panels',
    'workspace',
    'tabs',
    'container',
    'customizable',
    'gesture:drag',
    'gesture:resize',
    'gesture:drop-target',
    'persistent-layout',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    {
      part: 'dock',
      name: 'Dock root',
      role: 'The box the layout fills. Its outer edges are drop targets too: a panel dropped within 12 px of one takes a strip along that whole side.',
      phrase: 'the whole workspace'
    },
    {
      part: 'group',
      name: 'Group',
      role: 'A window that stacks its panels behind one tab strip and shows the active one. Groups tile the dock with no gaps or overlaps; a group left empty by a move closes.',
      phrase: 'one of the boxes with tabs'
    },
    {
      part: 'strip',
      name: 'Tab strip',
      role: 'The row of tabs on top of a group. A drop over it inserts the tab between the two tabs nearest the pointer, by their midpoints.',
      phrase: 'the tab bar'
    },
    {
      part: 'tab',
      name: 'Tab',
      role: 'Names a panel. A press activates it; a drag past 6 px moves the panel, and the tab stays in place, dimmed, until the drop.',
      phrase: 'the label you grab to move a panel'
    },
    {
      part: 'grip',
      name: 'Grip',
      role: 'Six dots at the end of the header. Dragging them moves the whole group: all its tabs together, or merged into another group.',
      phrase: 'the dots in the corner'
    },
    {
      part: 'panel',
      name: 'Panel',
      role: "The content. It lies in its own layer over its group's content slot, not inside the group's markup, so moving it to another group never remounts it.",
      phrase: 'what is inside the window'
    },
    {
      part: 'sash',
      name: 'Sash',
      role: 'The divider in the gap between two neighbours of a split, with a short grabber in the middle. Dragging it, or its arrow keys, moves the boundary; each side stops at its minimum size.',
      phrase: 'the line between panels you drag to resize them'
    },
    {
      part: 'drop-preview',
      name: 'Drop preview',
      role: "A translucent dashed box, there only while a drag is over a target that would change something: half a group beside an edge, the whole group over its middle, a thin line in a tab strip, a strip along the dock's side for an outer edge.",
      phrase: 'the shadow that shows where it will land'
    },
    {
      part: 'ghost',
      name: 'Drag ghost',
      role: "A copy of the dragged tab's label under the pointer, so the user sees what they carry.",
      phrase: 'the tab stuck to the cursor'
    }
  ],
  motion: [
    {
      part: 'group',
      when: 'drop',
      property: 'transform: translate; width, height',
      change:
        'from its old box to its new one, animated on the live element (FLIP) so the content reflows instead of scaling; a new window starts from the box of the window its tab came from, one with nothing to start from fades in',
      durationMs: 260,
      easing: { name: 'flipTransition default', value: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    },
    {
      part: 'panel',
      when: 'drop',
      property: 'transform: translate; width, height',
      change:
        'from the old content slot to the new one, together with its window; it stays mounted and keeps rendering',
      durationMs: 260,
      easing: { name: 'flipTransition default', value: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    },
    {
      part: 'tab',
      when: 'drop',
      property: 'transform: translate',
      change: 'slides to its new place, relative to its window, which makes its own move; tabs never resize',
      durationMs: 260,
      easing: { name: 'flipTransition default', value: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    },
    {
      part: 'drop-preview',
      when: 'drag',
      property: 'transform: translate; width, height',
      change:
        'glides from one zone’s rectangle to the next as the pointer crosses zones; it appears and vanishes at once, with no fade',
      durationMs: 120,
      easing: 'easeOut'
    },
    {
      part: 'ghost',
      when: 'drag',
      property: 'transform: translate',
      change: 'follows the pointer directly, centred under it and 22 px below; no transition',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'sash',
      when: 'hover, focus and drag',
      property: 'grabber background-color',
      change: 'light grey → ink; the boundary itself follows the pointer directly, with no transition',
      durationMs: 120,
      easing: 'ease'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep panels in their own keyed layer and only move them.',
      why: 'Rendered inside their groups’ markup, a moved panel is destroyed and recreated: an iframe reloads, a canvas clears, an editor loses its undo stack.'
    },
    {
      rule: 'Move pointer capture off the tab when the drag starts.',
      why: 'A tab moved or re-rendered mid-drag takes its capture with it; `solid-dnd` moves it to a hidden proxy element on `document.body`. Give iframes in the dock `pointer-events: none` for the drag, or they swallow the pointer, and page text `user-select: none`.'
    },
    {
      rule: 'Set `touch-action: none` on tabs, grips and sashes.',
      why: 'Otherwise touch scrolls the page instead of dragging.'
    },
    {
      rule: 'Widen the sash’s hit area and test the T-junctions.',
      why: 'A gap of a few pixels is too thin for a finger, so a pseudo-element widens it; where two sashes meet, the hit areas overlap and the later sash wins the press.'
    },
    {
      rule: 'Key each sash by its split and the child before its gap.',
      why: '`<Dock.Sashes>` keys by the child alone. When a drop wraps that child in a new split, as when Brushes splits Canvas in the story, the old sash keeps its old split: it lies flat on the neighbouring sash, swallows its presses and resizes nothing, while the new gap gets no sash. The demo renders its sashes with `createDockSash`, keyed by both.'
    },
    {
      rule: 'Put minimum sizes into the flex layout, not only into the sash.',
      why: 'Limits checked only by the sash still break when the window shrinks. `solid-dock` puts them into the flex layout as well, and a group takes the largest minimum of its panels.'
    },
    {
      rule: 'Show no preview for a drop that changes nothing, and merge equivalent ones.',
      why: 'A preview over the tab’s own group reads as a promise; an outer edge and a group edge that give the same layout must resolve to the same target, or the user sees two previews for one result.'
    },
    {
      rule: 'Let the nearest edge, in band widths, decide near corners.',
      why: 'Without that, the preview flickers between two sides.'
    },
    {
      rule: 'Give an empty workspace a drop hint and a way to reopen panels.',
      why: 'Closing the last panel leaves an empty root group with nothing to grab.'
    }
  ],
  related: [
    {
      slug: 'side-menu',
      relation: 'The reveal menu is there only while open; docked panels share the screen for good.'
    },
    {
      slug: 'card-stack',
      relation: 'Also many panels, but stacked in depth and seen one at a time, not tiled side by side.'
    },
    {
      slug: 'lego-board',
      relation:
        'Also a user-built layout, but plates sit freely on a grid and push each other apart; docking only splits and joins the area it fills.'
    }
  ],
  sources: [
    { label: 'Docking showcase (solid-dock)', href: '/ui-components-examples/docking', author: 'this workspace' },
    { label: 'dockview', href: 'https://dockview.dev' },
    { label: 'Golden Layout', href: 'https://golden-layout.com' },
    { label: 'FlexLayout', href: 'https://github.com/caplin/FlexLayout', author: 'Caplin' },
    {
      label: 'Customize window layouts in Visual Studio',
      href: 'https://learn.microsoft.com/en-us/visualstudio/ide/customizing-window-layouts-in-visual-studio',
      author: 'Microsoft'
    },
    {
      label: 'Blender manual: Areas',
      href: 'https://docs.blender.org/manual/en/latest/interface/window_system/areas.html'
    },
    {
      label: 'Photoshop workspace basics',
      href: 'https://helpx.adobe.com/photoshop/using/workspace-basics.html',
      author: 'Adobe'
    }
  ],
  implementations: [
    { label: 'solid-dock: the headless package this demo uses', path: 'packages/solid-dock/src/Dock.tsx' },
    { label: 'Dock controller, drag session and slot measuring', path: 'packages/solid-dock/src/createDock.ts' },
    { label: 'Layout model: groups, splits, moves, resize weights', path: 'packages/solid-dock/src/state.ts' },
    { label: 'Drop zones, docking guides and preview rectangles', path: 'packages/solid-dock/src/geometry.ts' },
    { label: 'FLIP animation of layout changes', path: 'packages/solid-dock/src/flip.ts' },
    {
      label: 'Showcase: playground, themes, constraints, stacked tabs',
      path: 'packages/ui-components-examples/docking/'
    }
  ],
  story: async (play) => {
    await play.frame(
      'Three groups tile the workspace: Layers and Brushes share a tab strip, Canvas sits over Timeline.'
    );
    await play.moveTo({ part: 'tab-brushes', x: 0.35 });
    play.down();
    await play.wait(140);
    await play.moveTo({ part: 'panel-canvas', x: 0.5, y: 0.5 }, { durationMs: 900 });
    await play.wait(250);
    await play.frame(
      'Dragging the Brushes tab: the ghost follows the pointer; over the middle of Canvas the preview covers all of it.'
    );
    await play.moveTo({ part: 'panel-canvas', x: 0.95, y: 0.5 }, { durationMs: 500 });
    await play.wait(250);
    await play.frame('In the right edge band the preview moves over the half Brushes would take.');
    await play.wait(300);
    play.up();
    await play.wait(90);
    await play.frame('Released, mid-flight: Canvas narrows while the Brushes window travels from where its tab was.');
    await play.wait(500);
    await play.frame('Docked: Canvas split and Brushes sits beside it, moved, not rebuilt.');
    // Off the middle: there the new sash between Canvas and Brushes meets this one.
    await play.moveTo({ part: 'sash-horizontal', x: 0.3 });
    play.down();
    await play.wait(120);
    await play.moveTo({ x: 0.55, y: 0.48 }, { durationMs: 700 });
    await play.wait(200);
    await play.frame('The sash between groups resizes them: Timeline grows, the row above shrinks.');
    play.up();
    await play.wait(300);
    await play.moveTo({ part: 'tab-timeline', x: 0.35 });
    play.down();
    await play.wait(140);
    await play.moveTo({ part: 'strip-layers', x: 0.75, y: 0.5 }, { durationMs: 1000 });
    await play.wait(250);
    await play.frame('Over a tab strip the preview is a thin line where the tab would go.');
    await play.moveTo({ part: 'panel-layers', x: 0.5, y: 0.55 }, { durationMs: 500 });
    await play.wait(300);
    await play.frame('Over the middle of a group the preview fills it: the tab will join that group.');
    await play.wait(300);
    play.up();
    await play.wait(700);
    await play.frame('Timeline is now a tab beside Layers; its empty group closed and Canvas took the height.');
  }
});
