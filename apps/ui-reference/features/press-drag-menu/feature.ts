import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Press-drag menu',
  summary: 'Press a tool to open its group, slide onto an alternative and lift to pick it; a tap leaves the menu open.',
  aliases: [
    { name: 'Spring-loaded menu', where: 'desktop toolbars' },
    { name: 'Press-and-hold menu', where: 'classic Mac OS' },
    { name: 'Tool flyout', where: 'Photoshop tool groups' },
    { name: 'Split button menu', where: 'related toolbar variant with a separate primary action' }
  ],
  misnomers: [
    'hold the button and slide to choose',
    'toolbar button with hidden tools',
    'tap opens but dragging picks',
    'зажать кнопку и отпустить на пункте',
    'инструменты под одной кнопкой',
    'меню открывается пока держишь'
  ],
  tags: [
    'menu',
    'overlay',
    'workspace',
    'selection',
    'gesture:tap',
    'gesture:press-drag-release',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    {
      part: 'stage',
      name: 'Contained stage',
      role: 'The placement boundary; menus cannot cover adjacent gallery tiles.'
    },
    { part: 'toolbar', name: 'Toolbar', role: 'Grouped tools sit beside an ordinary tool button.' },
    {
      part: 'trigger',
      name: 'Tool group trigger',
      role: 'Press opens immediately. A small corner mark advertises alternatives.'
    },
    { part: 'menu', name: 'Flyout', role: 'A list below the trigger, flipped above when there is insufficient room.' },
    { part: 'item', name: 'Tool choice', role: 'The pointed-at tool highlights; release commits it.' },
    {
      part: 'selection',
      name: 'Current tool',
      role: 'The committed tool, retained after the flyout closes; shown on the feature page, hidden in previews.'
    },
    {
      part: 'bottom-trigger',
      name: 'Edge trigger',
      role: 'The same group near the bottom demonstrates upward placement.'
    }
  ],
  motion: [
    {
      part: 'menu',
      when: 'hover open',
      property: 'visibility',
      change: 'hidden to visible after 180 ms of hover; press opens immediately',
      durationMs: 0,
      delayMs: 180,
      easing: 'linear'
    },
    {
      part: 'menu',
      when: 'hover leave',
      property: 'visibility',
      change: 'visible to hidden after a 300 ms grace period',
      durationMs: 0,
      delayMs: 300,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Remember how the menu opened.',
      why: 'Hover menus close on leave; a tap must leave a press-opened menu available for another tap.'
    },
    {
      rule: 'Hit-test in viewport coordinates and within this menu.',
      why: 'Captured and touch pointers still target the trigger; elementFromPoint finds the actual choice. A neighbouring preview must never receive a pick.'
    },
    {
      rule: 'Follow only the initiating pointer.',
      why: 'Another finger or scripted preview can move and release independently.'
    },
    {
      rule: 'Keep placement inside the preview stage.',
      why: 'Native popovers enter the top layer and escape overflow clipping. This demo uses a positioned descendant and implements dismissal explicitly.'
    },
    {
      rule: 'Avoid a second activation from the release click.',
      why: 'Picking on pointerup must close once; the subsequent click cannot choose again.'
    }
  ],
  related: [
    { slug: 'marking-menu', relation: 'Also chooses in one stroke, but direction selects a radial sector.' },
    {
      slug: 'safe-triangle',
      relation: 'Protects travel into a submenu; this menu instead gives hover a short closing grace period.'
    }
  ],
  sources: [{ label: 'Paint Flyout', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Native popover tool flyout', path: 'apps/paint/src/shared/ui/Flyout.tsx' },
    { label: 'Point-anchored choice popup', path: 'apps/paint-lab/legacy/tile-cluster/createPickPopup.ts' },
    { label: 'Value grid variant', path: 'apps/paint-lab/legacy/tile-cluster/ValueButton.tsx' },
    { label: 'Brush size grid variant', path: 'apps/paint/src/features/brush-size/BrushSizeGrid.tsx' }
  ],
  story: async (play) => {
    play.use('touch');
    await play.frame('Tool groups have a corner mark; ordinary tools do not.');
    await play.moveTo('trigger');
    play.down();
    await play.wait(220);
    await play.frame('Press opens the tool group immediately.');
    await play.moveTo({ part: 'item', nth: 1 });
    await play.frame('Slide to Brush while still holding.');
    play.up();
    await play.wait(200);
    await play.frame('Lift commits Brush and closes the menu.');
    await play.click('trigger');
    await play.wait(200);
    await play.frame('A tap leaves the menu open for a separate choice.');
    await play.click({ part: 'item', nth: 2 });
    await play.click('bottom-trigger');
    await play.wait(200);
    await play.frame('Near the bottom edge, the menu flips upward inside the stage.');
    await play.click({ part: 'item', nth: 0 });
    await play.wait(300);
  }
});
