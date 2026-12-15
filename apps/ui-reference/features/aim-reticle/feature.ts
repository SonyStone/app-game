import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Aim reticle',
  summary:
    'A sight follows the pointer over a neutral map, forecasts a path from a directional token and fills a ring while charging.',
  aliases: [
    { name: 'Crosshair', where: 'Action games' },
    { name: 'Ballistic reticle', where: 'Weapon sights' },
    { name: 'Firing solution', where: 'Trajectory HUDs' },
    { name: 'Charge ring', where: 'Charged weapons' },
    { name: 'Trajectory preview', where: 'Artillery games' }
  ],
  misnomers: [
    'plus sign instead of the mouse',
    'line showing where the shot goes',
    'circle filling around the cursor',
    'прицел вместо курсора',
    'линия куда попадёт снаряд',
    'кольцо зарядки вокруг мышки'
  ],
  tags: ['canvas', 'hud', 'overlay', 'input:mouse', 'input:pen-hover', 'input:hover-required', 'input:keyboard'],
  parts: [
    {
      part: 'playfield',
      name: 'Playfield',
      role: 'Owns pointer coordinates and hides the normal cursor only during active play.'
    },
    {
      part: 'origin',
      name: 'Origin token',
      role: 'A directional disc at the forecast origin; its heading notch follows the sight.'
    },
    { part: 'target', name: 'Target', role: 'A circular body used for hit and shallow glancing impacts.' },
    { part: 'wall', name: 'Wall', role: 'Either of two solid segments which stop the forecast.' },
    {
      part: 'forecast',
      name: 'Shot line',
      role: 'Stops at the first impact or weapon reach; red for hit and orange for glance.'
    },
    { part: 'wall-tick', name: 'Obstruction tick', role: 'A short bar across the shot at the blocking wall.' },
    { part: 'reticle', name: 'Crosshair', role: 'Tracks each pointer event; fades beyond the weapon reach.' },
    {
      part: 'charge-ring',
      name: 'Charge ring',
      role: 'Fills clockwise during a one-second hold; resets on release or cancellation.'
    },
    { part: 'menu-toggle', name: 'Pause trigger', role: 'Disables aiming and restores the cursor.' },
    { part: 'menu', name: 'Paused menu', role: 'Explains that play is paused and offers Resume.' },
    {
      part: 'status',
      name: 'Text verdict',
      role: 'Names miss, hit, glance, blocked, charge and beyond reach without relying on color.'
    }
  ],
  motion: [
    {
      part: 'reticle',
      when: 'pointermove',
      property: 'transform',
      change: 'Translate to each mouse or pen coordinate without interpolation',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'charge-ring',
      when: 'hold',
      property: 'stroke-dasharray',
      change: '0 → 100 around a 19 px radius',
      durationMs: 1000,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Move the sight in the pointer handler.',
      why: 'The simulation frame can trail the mouse; interpolation adds aiming latency.'
    },
    {
      rule: 'Restore the cursor on disable, target replacement and disposal.',
      why: 'Menus, paused views and editing tools need their normal pointer.'
    },
    {
      rule: 'Ignore touch coordinates.',
      why: 'A finger is not a hover sight; a game needs a separate touch aiming control.'
    },
    {
      rule: 'Keep forecasts consistent with the actual weapon.',
      why: 'This straight-line model is illustrative. Connect the forecast to the application’s actual collision and range rules.'
    },
    { rule: 'Stop at the nearest obstruction.', why: 'A target behind a wall must never produce a hit verdict.' }
  ],
  related: [
    { slug: 'match-hud', relation: 'Shows match state rather than the shot under the pointer.' },
    {
      slug: 'eyedropper-loupe',
      relation: 'Also follows the pointer directly, but magnifies pixels instead of predicting a shot.'
    }
  ],
  sources: [{ label: 'Tanki aim overlay and forecast', href: '/tanki', author: 'this workspace' }],
  implementations: [
    { label: 'Headless pointer and cursor lifecycle', path: 'apps/ui-reference/features/aim-reticle/createReticle.ts' },
    { label: 'Small straight-line forecast', path: 'apps/ui-reference/features/aim-reticle/forecastLine.ts' },
  ],
  story: async (play) => {
    await play.moveTo({ part: 'playfield', x: 0.72, y: 0.46 });
    await play.wait(300);
    await play.frame('Miss: the sight follows the mouse over the light grid; the line begins at the blue token.');
    await play.moveTo({ part: 'playfield', x: 0.8125, y: 0.25 }, { durationMs: 650 });
    await play.wait(350);
    await play.frame('Hit: the red forecast stops on the target.');
    await play.moveTo({ part: 'playfield', x: 0.8125, y: 0.3133 }, { durationMs: 400 });
    await play.wait(300);
    await play.frame('Glance: a shallow impact turns the sight orange.');
    await play.moveTo({ part: 'playfield', x: 0.85, y: 0.75 }, { durationMs: 650 });
    await play.wait(350);
    await play.frame('Blocked: a perpendicular tick marks the first wall.');
    play.down();
    await play.wait(550);
    await play.frame('Hold: the charge ring fills clockwise around the sight.');
    await play.wait(550);
    await play.frame('Fully charged: the ring completes after one second.');
    play.up();
    await play.moveTo({ part: 'playfield', x: 0.98, y: 0.04 });
    await play.wait(300);
    await play.frame('Beyond reach: the sight and the remaining line fade.');
    await play.click('menu-toggle');
    await play.moveTo({ part: 'playfield', x: 0.8, y: 0.7 });
    await play.frame('Menu open: the forecast disappears and the normal cursor returns.');
    await play.wait(600);
    await play.click('menu-toggle');
  }
});
