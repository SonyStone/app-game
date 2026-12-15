import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Colour wheel with gamut mask',
  summary: 'Turn a hue ring, pick within its rotating triangle, or shape a polygon that limits picks on a colour disk.',
  aliases: [
    { name: 'HSV triangle', where: 'GIMP, Krita, Painter' },
    { name: 'Colour wheel', where: 'Coolorus' },
    { name: 'Gamut mask', where: 'James Gurney, Krita, Coolorus' },
    { name: 'Harmony wheel', where: 'Adobe Color' }
  ],
  misnomers: [
    'rainbow ring with a triangle inside',
    'polygon over a colour circle',
    'limit my painting palette',
    'круг выбора цвета с треугольником',
    'маска цветов на круге',
    'ограничить палитру многоугольником'
  ],
  tags: [
    'value-input',
    'workspace',
    'gesture:drag',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'wheel', name: 'Colour field', role: 'Canvas field with SVG hit targets, scaled together in a square.' },
    { part: 'hue-ring', name: 'Hue ring', role: 'Angle chooses hue, clockwise from red at the top.' },
    {
      part: 'selection',
      name: 'Selection thumb',
      role: 'Shows saturation/value in the triangle, hue/saturation on the OKLCH disk.'
    },
    {
      part: 'mask',
      name: 'Gamut mask',
      role: 'Dims excluded colours and projects outside picks onto the nearest polygon edge.'
    },
    { part: 'corner', name: 'Mask corner', role: 'Drag within the disk; double-tap removes, down to three corners.' },
    { part: 'edge', name: 'Insertion dot', role: 'Drag an edge midpoint to insert a corner, up to sixteen.' },
    { part: 'requested', name: 'Requested pick', role: 'Dashed marker shows the pointer location before clamping.' },
    {
      part: 'readout',
      name: 'Live and settled values',
      role: 'Live follows edits; Set updates when the gesture ends. Shown on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'selection',
      when: 'drag',
      property: 'position',
      change: 'Follows input immediately; canvas paints at most once per animation frame.',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep the previous coordinates while they still produce the same hex.',
      why: 'Grey and black cannot encode a hue; reparsing each edit loses it and quantizes precise coordinates.'
    },
    {
      rule: 'Use barycentric weights and nearest-edge projection for triangle picks.',
      why: 'Clamping saturation and value independently does not project onto the nearest visible edge.'
    },
    {
      rule: 'Keep one pointer owner and a stable capture element.',
      why: 'Other previews, a second finger and replaced mask handles must not steal or finish a drag.'
    },
    { rule: 'Guard zero-length polygon edges.', why: 'Dragging adjacent corners together otherwise divides by zero.' },
    {
      rule: 'Separate live changes from settle.',
      why: 'Painting can update continuously while persistence runs only after the edit ends.'
    }
  ],
  related: [
    { slug: 'color-picker', relation: 'The separate plain picker uses an SV square and editable fields.' },
    {
      slug: 'eyedropper-loupe',
      relation: 'Samples an existing canvas colour rather than constructing one geometrically.'
    }
  ],
  sources: [{ label: 'Paint hue triangle and gamut wheel', href: '/paint/components', author: 'this workspace' }],
  implementations: [
    { label: 'Rotating HSV control', path: 'apps/paint/src/features/hue-triangle/HueTriangle.tsx' },
    { label: 'Triangle mapping', path: 'apps/paint/src/features/hue-triangle/triangleGeometry.ts' },
    { label: 'OKLCH wheel and harmony controls', path: 'apps/paint/src/features/color-wheel/ColorWheel.tsx' },
    { label: 'Mask editing and clamping', path: 'apps/paint/src/features/color-wheel/wheelGeometry.ts' },
    { label: 'RYB ring and lightness lock variant', path: 'apps/paint/src/features/coolorus-wheel/CoolorusWheel.tsx' }
  ],
  story: async (play) => {
    await play.wait(200);
    await play.frame('HSV: the hue corner points toward the ring hue.');
    await play.drag({ part: 'wheel', x: 0.91, y: 0.5 }, { from: { part: 'wheel', x: 0.5, y: 0.09 }, durationMs: 650 });
    await play.wait(100);
    await play.frame('Turn the ring: the triangle rotates with hue.');
    await play.click({ part: 'wheel', x: 0.58, y: 0.53 });
    await play.wait(150);
    await play.frame('Pick inside the triangle to set saturation and value.');
    await play.click('disk-mode');
    await play.wait(200);
    await play.frame('The OKLCH disk dims colours outside the polygon mask.');
    await play.drag({ part: 'wheel', x: 0.65, y: 0.28 }, { from: { part: 'corner', nth: 0 }, durationMs: 650 });
    await play.wait(150);
    await play.frame('Drag a mask corner to reshape the allowed palette.');
    await play.click({ part: 'wheel', x: 0.82, y: 0.5 });
    await play.wait(250);
    await play.frame('Pick outside: the dashed request stays outside, the selection clamps to the nearest edge.');
    await play.wait(900);
  }
});
