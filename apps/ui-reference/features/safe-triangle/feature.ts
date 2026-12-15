import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Submenu safe triangle',
  summary:
    'A diagonal move toward an open submenu crosses sibling rows without replacing it; resting for 400 ms lets the hovered sibling take over.',
  aliases: [
    { name: 'Menu aim', where: 'Amazon mega menu, Ben Kamens' },
    { name: 'Safe area / hover triangle', where: 'Radix terminology' },
    { name: 'Submenu intent detection' }
  ],
  misnomers: [
    'menu stays open when crossing other rows',
    'diagonal submenu hover protection',
    'triangle between cursor and dropdown',
    'подменю не пропадает по диагонали',
    'треугольник между курсором и меню',
    'соседний пункт не перехватывает мышь'
  ],
  tags: [
    'menu',
    'hierarchy',
    'input:mouse',
    'input:pen-hover',
    'input:hover-required',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'menu', name: 'Parent menu', role: 'The category rows beside the open submenu.' },
    { part: 'item-', name: 'Parent item', role: 'Hover opens its submenu unless another submenu has the aim guard.' },
    { part: 'submenu', name: 'Submenu', role: 'A right-opening panel whose near corners form the triangle base.' },
    {
      part: 'safe-area',
      name: 'Safe triangle',
      role: 'Blue while tracking; green while aiming, with the apex frozen at the previous pointer location.',
      phrase: 'the triangle that stops other rows from stealing the submenu'
    },
    {
      part: 'triangle-toggle',
      name: 'Geometry toggle',
      role: 'Shows or hides the diagnostic triangle on the feature page without changing the guard; hidden in previews.'
    },
    {
      part: 'aim-status',
      name: 'Aim status',
      role: 'Text distinguishes tracking from aiming on the feature page without relying on color; hidden in previews.'
    },
    {
      part: 'option',
      name: 'Submenu option',
      role: 'A command that can be clicked, tapped or activated from the keyboard.'
    }
  ],
  motion: [
    {
      part: 'safe-area',
      when: 'rest inside the triangle',
      property: 'aim guard',
      change: 'held submenu → hovered sibling, after no movement',
      durationMs: 400,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Freeze the apex while aiming.',
      why: 'Moving it with the cursor changes the protected corridor and drops diagonal crossings.'
    },
    {
      rule: 'Expire on rest, not total travel time.',
      why: 'Each move restarts the 400 ms stall timer. A user who pauses over a sibling can still choose it.'
    },
    {
      rule: 'Cancel on departure, arrival and explicit activation.',
      why: 'An old timer must not override a later tap or keyboard choice.'
    },
    {
      rule: 'Measure the actual submenu near edge.',
      why: 'Offsets, scrolling and resized menus change the geometry. This extraction opens to the right; a left-opening menu needs its right edge instead.'
    },
    {
      rule: 'Reject zero-area triangles.',
      why: 'Collinear points otherwise pass the sign test and can falsely guard unrelated points.'
    },
    {
      rule: 'Scope pointer input to the menu instance.',
      why: 'Other previews and unrelated page movement must not steer this menu.'
    }
  ],
  related: [
    {
      slug: 'press-drag-menu',
      relation: 'Selects by holding and dragging; safe triangles infer intent from unpressed hover movement.'
    },
    {
      slug: 'side-menu',
      relation: 'Reveals a navigation panel; this pattern protects a nested submenu during pointer travel.'
    }
  ],
  sources: [
    { label: 'Paint safe triangle menu', href: '/paint/components', author: 'this workspace' },
    {
      label: "Breaking down Amazon's mega dropdown",
      href: 'https://bjk5.com/post/44698559168/breaking-down-amazons-mega-dropdown',
      author: 'Ben Kamens'
    },
    { label: 'jQuery-menu-aim', href: 'https://github.com/kamens/jQuery-menu-aim', author: 'Ben Kamens' }
  ],
  implementations: [
    { label: 'Original Paint menu and aim guard', path: 'packages/paint-examples/safe-triangle-menu/safe-triangle-menu.tsx' },
    { label: 'Copyable headless aim guard', path: 'apps/ui-reference/features/safe-triangle/createMenuAim.ts' }
  ],
  story: async (play) => {
    play.use('mouse');
    await play.moveTo({ part: 'item-0', x: 0.12 }, { durationMs: 180 });
    await play.moveTo({ part: 'item-0', x: 0.25 }, { durationMs: 120 });
    await play.frame('Status opens; the blue triangle follows the pointer.');
    await play.moveTo({ part: 'item-1', x: 0.92, y: 0.15 }, { durationMs: 240 });
    await play.frame('Crossing People diagonally: the green triangle holds Status open.');
    await play.moveTo({ part: 'submenu', x: 0.3, y: 0.5 }, { durationMs: 200 });
    await play.frame('Arriving in Status clears the guard; the submenu is reachable.');
    await play.moveTo({ part: 'item-0', x: 0.12 }, { durationMs: 200 });
    await play.moveTo({ part: 'item-0', x: 0.25 }, { durationMs: 120 });
    await play.moveTo({ part: 'item-1', x: 0.92, y: 0.15 }, { durationMs: 240 });
    await play.frame('Pause over People inside the triangle: Status is still protected.');
    await play.wait(450);
    await play.frame('After 400 ms of rest, People takes over without another pointer move.');
    await play.wait(650);
  }
});
