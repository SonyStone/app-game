import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Saved view strip',
  summary: 'Save camera views, fly to a thumbnail, or scrub continuously along the route between them.',
  aliases: [
    { name: 'Camera bookmarks', where: '3D editors' },
    { name: 'View presets' },
    { name: 'Named views', where: 'CAD' },
    { name: 'Thumbnail route scrubber' },
    { name: 'Scenes', where: 'Figma prototype' }
  ],
  misnomers: [
    'row of camera pictures',
    'drag through saved positions',
    'bookmarks for zoom',
    'лента сохранённых ракурсов',
    'картинки для перелёта по документу',
    'закладки масштаба'
  ],
  tags: [
    'navigation',
    'workspace',
    'canvas',
    'gesture:tap',
    'gesture:scrub',
    'input:mouse',
    'input:pen',
    'input:touch',
    'input:keyboard'
  ],
  parts: [
    { part: 'viewport', name: 'Viewport', role: 'Clips the document around the camera center.' },
    { part: 'camera', name: 'Document camera', role: 'Pans, rotates and changes inverse magnification.' },
    { part: 'save', name: 'Save view', role: 'Stores the current camera as the fourth bookmark.' },
    { part: 'strip', name: 'Saved view strip', role: 'Ordered scrollable route; drag with mouse or pen to scrub.' },
    {
      part: 'thumbnail',
      name: 'View thumbnail',
      role: 'Wireframe preview of a saved camera. Its button starts a flight.'
    },
    { part: 'status', name: 'Camera status', role: 'Reports the destination or fractional route position.' }
  ],
  motion: [
    {
      part: 'camera',
      when: 'visit',
      property: 'transform',
      change:
        'Pull back, travel and settle exactly on the saved camera; duration grows with perceived path length up to 4000 ms',
      durationMs: 1100,
      easing: { name: 'Quintic smootherstep', value: 't * t * t * (t * (6 * t - 15) + 10)' }
    },
    {
      part: 'camera',
      when: 'scrub',
      property: 'transform',
      change: 'Fractional position along the same flight path, without a timed animation',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Wait until horizontal movement exceeds 4 px before scrubbing.',
      why: 'Small hand movement must still allow a thumbnail click.'
    },
    {
      rule: 'Suppress the pointer click after a scrub.',
      why: 'Release over a thumbnail must leave the interpolated camera in place, without starting a flight.'
    },
    {
      rule: 'Let touch scroll natively.',
      why: 'Capturing touch for scrubbing would make overflowed bookmarks hard to reach.'
    },
    {
      rule: 'Use live thumbnail centers in list order.',
      why: 'Fractional interpolation must survive scrolling and right-to-left layout.'
    },
    {
      rule: 'Cancel a running flight before scrubbing or another visit.',
      why: 'Only one operation may write the displayed camera at a time.'
    },
    {
      rule: 'Track the opening pointer and dispose capture and animation frames.',
      why: 'Other pointers and gallery previews must not finish the gesture or keep work running after unmount.'
    }
  ],
  related: [
    { slug: 'pan-zoom', relation: 'Direct camera movement creates the views that this strip bookmarks.' },
    {
      slug: 'minimap',
      relation: 'Shows spatial context and a viewport rectangle; the strip shows an ordered route of chosen cameras.'
    }
  ],
  sources: [{ label: 'GPU text viewer saved views', href: '/gpu-text-rendering', author: 'this workspace' }],
  implementations: [
    { label: 'Headless strip', path: 'apps/ui-reference/features/saved-views/createViewStrip.ts' },
    { label: 'Renderer-independent flight', path: 'apps/ui-reference/features/saved-views/planFlight.ts' },
    { label: 'Original thumbnail strip', path: 'apps/gpu-text-rendering/src/features/viewer/SavedViewStrip.tsx' },
    { label: 'Original saved view state', path: 'apps/gpu-text-rendering/src/features/viewer/createSavedViews.ts' },
    { label: 'Original camera flights and tours', path: 'apps/gpu-text-rendering/src/features/camera/makeViewTour.ts' }
  ],
  story: async (play) => {
    await play.frame('Three detail bookmarks sit below the document overview.');
    await play.click('save');
    await play.frame('Save view adds the current camera as a fourth document thumbnail.');
    await play.click('view-1');
    await play.wait(4100);
    await play.frame('View 1 is the departure camera for a flight across the document.');
    await play.click('view-3');
    await play.wait(650);
    await play.frame('The camera pulls back while flying toward the third detail.');
    await play.wait(3600);
    await play.frame('The flight settles exactly on view 3.');
    await play.moveTo('view-1');
    play.down();
    await play.moveTo({ part: 'view-2', x: 0.25 }, { durationMs: 1100 });
    await play.frame('Dragging past 4 px scrubs to a fractional camera between views 1 and 2.');
    play.up();
    await play.wait(250);
    await play.frame('Release keeps the interpolated camera and does not activate a thumbnail.');
  }
});
