import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Off-screen indicator',
  summary:
    'A point of interest stays visible at the map edge with an arrow toward its true position, then becomes an ordinary mark when panning brings it into view.',
  aliases: [
    { name: 'Off-screen marker', where: 'game HUDs' },
    { name: 'Edge indicator', where: 'map overlays' },
    { name: 'Screen-edge waypoint', where: 'navigation and games' },
    { name: 'Objective marker', where: 'game HUDs' },
    { name: 'Waypoint indicator', where: 'Navigation maps' }
  ],
  misnomers: [
    'arrow stuck to the screen border',
    'show where the target went off screen',
    'keep the waypoint in view',
    'стрелка на краю экрана',
    'цель за экраном',
    'маркер прилипает к границе карты'
  ],
  tags: [
    'hud',
    'overlay',
    'navigation',
    'canvas',
    'gesture:drag',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:fade'
  ],
  parts: [
    {
      part: 'map',
      name: 'Map viewport',
      role: 'Drag to move the world under the fixed view boundary.',
      phrase: 'the map you can drag'
    },
    {
      part: 'target',
      name: 'World target',
      role: 'A dashed diamond at the actual projected world point, clipped by the viewport.'
    },
    { part: 'overlay', name: 'Non-interactive overlay', role: 'Holds the markers without intercepting map input.' },
    {
      part: 'marker',
      name: 'Objective marker',
      role: 'An objective glyph, clamped 34 px inside each edge. It becomes a light on-screen mark inside the safe area.'
    },
    {
      part: 'arrow',
      name: 'Direction arrow',
      role: 'Points from screen centre toward the original projected point, including a zero-radian right arrow.'
    },
    {
      part: 'expire',
      name: 'Fade control',
      role: 'Starts a short marker lifetime so the last 800 ms fade can be inspected.'
    },
    { part: 'reset', name: 'Reset control', role: 'Restores the initial camera and persistent markers.' }
  ],
  motion: [
    {
      part: 'marker',
      when: 'pan',
      property: 'left, top',
      change: 'Tracks the projected target immediately, clamping each axis at a 34 px inset.',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'arrow',
      when: 'pan',
      property: 'transform: rotate',
      change: 'Tracks the angle from screen centre to the unclamped point; disappears inside the safe area.',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'marker',
      when: 'expiry',
      property: 'opacity',
      change: '1 → 0 over the final 0.8 seconds.',
      durationMs: 800,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Calculate direction before clamping.',
      why: 'Using the held point loses the true target bearing, especially when only one axis clamps.'
    },
    {
      rule: 'Test edge against undefined, not truthiness.',
      why: 'A target directly to the right has angle 0 and still needs an arrow.'
    },
    {
      rule: 'Clamp axes independently.',
      why: 'This preserves the source behaviour where markers slide along the edge; ray-to-rectangle intersection gives different positions.'
    },
    {
      rule: 'Use one clock and one coordinate system.',
      why: 'World units, CSS pixels and device pixels cannot be mixed. Expiry and now must share seconds.'
    },
    {
      rule: 'Keep the overlay out of hit testing.',
      why: 'A marker must not block the map drag that brings its target into view.'
    },
    {
      rule: 'Bound opacity and handle tiny viewports.',
      why: 'Expired markers must not have negative opacity, and opposing insets must not reverse the allowed range.'
    }
  ],
  related: [
    {
      slug: 'minimap',
      relation: 'A minimap shows a separate overview; edge markers keep selected destinations in the main view.'
    },
    { slug: 'pan-zoom', relation: 'Panning changes the camera; the markers describe destinations outside that camera.' }
  ],
  sources: [{ label: 'Tanki KOTH radio callouts and overlay', href: '/tanki', author: 'this workspace' }],
  implementations: [],
  story: async (play) => {
    await play.frame(
      'On the light grid, the diamond is beyond the right edge, the circle is visible and the star points down-left.'
    );
    await play.moveTo({ part: 'map', x: 0.82, y: 0.55 });
    play.down();
    await play.moveTo({ part: 'map', x: 0.66, y: 0.64 }, { durationMs: 600 });
    await play.frame('The map moves left and down. The diamond slides down the right edge, still pointing outward.');
    await play.moveTo({ part: 'map', x: 0.22, y: 0.64 }, { durationMs: 900 });
    play.up();
    await play.frame('The diamond enters the view. Its arrow disappears and the light mark sits on the target.');
    await play.wait(500);
    await play.drag({ part: 'map', x: 0.82, y: 0.55 }, { from: { part: 'map', x: 0.22, y: 0.64 }, durationMs: 900 });
    await play.frame('Pan back: The diamond becomes an edge indicator again, and the circle returns to view.');
    await play.click('expire');
    await play.wait(800);
    await play.frame('Near expiry, all objective markers fade over their last 800 ms.');
    await play.wait(500);
  }
});
