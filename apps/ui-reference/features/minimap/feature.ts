import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Minimap navigator',
  summary: 'A small overview marks the visible area of a large document; drag its marker or click to move the view.',
  aliases: [
    { name: 'Navigator panel', where: 'Photoshop' },
    { name: 'Overview map' },
    { name: 'Bird’s-eye view' },
    { name: 'Minimap', where: 'VS Code and games' }
  ],
  misnomers: [
    'little map in the corner',
    'small preview with a moving rectangle',
    'drag the box to move the canvas',
    'карта документа в углу',
    'маленькое окно навигации',
    'прямоугольник видимой области'
  ],
  tags: [
    'navigation',
    'workspace',
    'canvas',
    'hud',
    'gesture:drag',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'viewport', name: 'Main viewport', role: 'Window onto a larger document.' },
    { part: 'document', name: 'Document', role: 'GPU document artwork moves beneath the fixed viewport.' },
    { part: 'overview', name: 'Overview', role: 'Fits the whole document and accepts navigation presses.' },
    { part: 'marker', name: 'View marker', role: 'Clipped polygon of the visible camera area, including rotation.' },
    { part: 'rotation', name: 'Rotation toggle', role: 'Switches between an aligned and a 30-degree rotated camera.' }
  ],
  motion: [
    {
      part: 'marker',
      when: 'drag or jump',
      property: 'polygon points',
      change: 'Follows the camera immediately, clipped to document edges',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Project the actual viewport corners in perimeter order.',
      why: 'A bounding rectangle exaggerates coverage when the camera is rotated; unordered corners create a crossing polygon.'
    },
    {
      rule: 'Share one aspect-aware transform in both directions.',
      why: 'Letterboxing and inverted world Y must affect hit coordinates as well as drawing.'
    },
    {
      rule: 'Clip the polygon against document bounds.',
      why: 'Clamping corners individually distorts the shape at the edges.'
    },
    {
      rule: 'Retain the marker grab offset and initiating pointer id.',
      why: 'The camera should not jump on a marker press or follow another finger or preview.'
    },
    {
      rule: 'Reuse resident preview content and pause hidden rendering.',
      why: 'A navigator should not create a second full-resolution image pipeline.'
    }
  ],
  related: [
    {
      slug: 'pan-zoom',
      relation:
        'Direct canvas gestures move and scale the view; the minimap offers absolute navigation and persistent location context.'
    }
  ],
  sources: [
    { label: 'GPU document minimap', href: '/gpu-text-rendering', author: 'this workspace' },
    { label: 'PSD image navigator', href: '/psd-viewer', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Headless minimap used here', path: 'apps/ui-reference/features/minimap/createMinimap.ts' },
    { label: 'GPU page outlines and camera mapping', path: 'apps/gpu-text-rendering/src/features/minimap/Minimap.tsx' },
  ],
  story: async (play) => {
    await play.click('overview');
    await play.frame('The overview fits the whole document. The rotated quad marks the viewport.');
    await play.drag({ part: 'overview', x: 0.68, y: 0.38 }, { from: 'marker', durationMs: 900 });
    await play.frame('Dragging the marker pans the document while preserving the grab offset.');
    await play.click({ part: 'overview', x: 0.18, y: 0.78 });
    await play.frame('A background click jumps to the lower left; the marker clips at the edge.');
    await play.click('rotation');
    await play.frame('With rotation off, the marker aligns with the document axes.');
    await play.click('rotation');
    await play.click({ part: 'overview', x: 0.5, y: 0.5 });
    await play.frame('The camera returns to the middle with its rotated viewport intact.');
  }
});
