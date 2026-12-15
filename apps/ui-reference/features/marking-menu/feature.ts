import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Marking menu',
  summary:
    'Commands surround the press: hold and tap a visible item, or flick in its remembered direction and release.',
  aliases: [
    { name: 'Pie menu', where: 'Blender, Maya' },
    { name: 'Radial menu' },
    { name: 'Pop-up palette', where: 'Krita' },
    { name: 'Quick menu', where: 'Procreate QuickMenu' }
  ],
  misnomers: [
    'circle of tools around the cursor',
    'hold then swipe to pick a tool',
    'menu you can use without looking',
    'круговое меню вокруг курсора',
    'зажать и махнуть в сторону инструмента',
    'кнопки по кругу под пером'
  ],
  tags: [
    'menu',
    'overlay',
    'workspace',
    'gesture:tap',
    'gesture:long-press',
    'gesture:press-drag-release',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:barrel-button',
    'input:keyboard',
    'motion:fade',
    'origin:paint'
  ],
  parts: [
    {
      part: 'surface',
      name: 'Invocation surface',
      role: 'Hold anywhere for 350 ms, or use a secondary press to open immediately.'
    },
    {
      part: 'ring',
      name: 'Command ring',
      role: 'Fixed clockwise directions shared by the visible and remembered gestures.'
    },
    {
      part: 'dead-zone',
      name: 'Center and dead zone',
      role: 'The 22 px center radius plus an 8 px buffer selects nothing; its close button dismisses the ring.'
    },
    {
      part: 'item',
      name: 'Command',
      role: 'A tap target placed on a 72 px radius; its angular slot extends indefinitely during a flick. Disabled commands never match.'
    },
    {
      part: 'caption',
      name: 'Live caption',
      role: 'Names the highlighted command or last choice on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'ring',
      when: 'open',
      property: 'opacity',
      change: '0 → 1; selection is available immediately',
      durationMs: 120,
      easing: 'easeOut'
    }
  ],
  pitfalls: [
    {
      rule: 'Hit-test angles past the dead zone, without an outer radius.',
      why: 'A practiced flick can overshoot the visible button and must still choose the same direction.'
    },
    {
      rule: 'An empty release keeps the menu open.',
      why: 'Releasing in the center switches to tap mode instead of dismissing the commands.'
    },
    {
      rule: 'Keep directions stable, including disabled and empty slots.',
      why: 'Compacting a ring destroys the gesture the user learned.'
    },
    {
      rule: 'Track only the opening pointer.',
      why: 'Another finger or a different gallery preview must never move or finish this gesture.'
    },
    {
      rule: 'Clamp the visible ring, preserving the original flick origin.',
      why: 'At an edge the labels must fit, while moving the flick origin would turn a stationary release into a choice.'
    },
    { rule: 'Close before running the command.', why: 'Callbacks may open another interface or unmount the owner.' }
  ],
  related: [
    {
      slug: 'press-drag-menu',
      relation: 'Also chooses on release, but follows visible list targets rather than remembered radial directions.'
    },
    {
      slug: 'safe-triangle',
      relation: 'Protects travel towards a submenu; a marking menu directly maps travel direction to a command.'
    }
  ],
  sources: [{ label: 'Paint radial menu and picker input', href: '/paint/components', author: 'this workspace' }],
  implementations: [
    { label: 'Original angle picker', path: 'apps/paint/src/features/radial-menu/createRadialMenu.ts' },
    { label: 'Polar layout and live caption', path: 'apps/paint/src/features/radial-menu/RadialMenu.tsx' },
    { label: 'Original picker tests', path: 'apps/paint/src/features/radial-menu/createRadialMenu.test.ts' },
    { label: 'Move/release/cancel contract', path: 'packages/navigation-puck/src/input.ts' },
    { label: 'QuickMenu flick variant', path: 'apps/paint-lab/src/variants/puck/createFlick.ts' },
    { label: 'Editable ring sectors', path: 'apps/paint-lab/legacy/tile-cluster/RingEditor.tsx' }
  ],
  story: async (play) => {
    await play.frame('Hold anywhere to reveal commands around the press.');
    await play.moveTo({ x: 0.5, y: 0.5 });
    play.down();
    await play.wait(500);
    await play.frame('The ring opens. The center and its 8 px buffer select nothing.');
    play.up();
    await play.wait(200);
    await play.frame('Release in the center leaves the commands open for a tap.');
    await play.click({ part: 'item', nth: 0 });
    await play.wait(300);
    await play.frame('Tap Brush to run it and close the ring.');
    await play.moveTo({ x: 0.5, y: 0.5 });
    play.down();
    await play.wait(430);
    await play.moveTo({ x: 0.96, y: 0.5 }, { durationMs: 240 });
    await play.frame('Flick east. Erase stays highlighted even beyond its button.');
    play.up();
    await play.wait(300);
    await play.frame('Release runs Erase. The same directions work without aiming at a button.');
  }
});
