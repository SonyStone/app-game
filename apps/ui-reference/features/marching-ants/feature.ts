import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Marching ants selection outline',
  summary:
    'Moving black and white dashes trace a selection, its islands and holes, at a constant screen size through zoom.',
  aliases: [
    { name: 'Selection border', where: 'Photoshop' },
    { name: 'Marching ants', where: 'GIMP and Krita' }
  ],
  misnomers: ['moving dotted line around selection', 'animated dashed outline', 'selection with a hole'],
  tags: [
    'selection',
    'canvas',
    'workspace',
    'gesture:drag',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'canvas', name: 'Picture', role: 'Neutral light and dark regions underneath the selection overlay.' },
    {
      part: 'selection',
      name: 'Selection boundary rings',
      role: 'Boolean union and subtraction produce outlines for islands and holes, with no internal seams.'
    },
    {
      part: 'marching-ants',
      name: 'Complementary dashes',
      role: 'Two strokes with 4 px dark and light dashes, phase shifted by one dash.'
    }
  ],
  motion: [
    {
      part: 'marching-ants',
      when: 'selection visible',
      property: 'stroke-dashoffset',
      change: '8 screen px per cycle; paused in hidden tabs and for reduced motion',
      durationMs: 800,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Draw light dashes as well as dark ones.',
      why: 'Either color alone disappears against parts of an image.'
    },
    {
      rule: 'Keep dash length and offset in screen pixels.',
      why: 'Zoom should magnify the image and selection geometry, without stretching the dashes or speeding up their motion.'
    },
    {
      rule: 'Trace the combined selection mask.',
      why: 'Drawing overlapping source shapes leaves internal seams and cannot represent subtraction correctly.'
    },
    {
      rule: 'Pause animation for hidden documents and reduced motion.',
      why: 'This demo saves background work and retains a static legible boundary. It does not claim these policies are native application defaults.'
    }
  ],
  related: [
    { slug: 'path-draft', relation: 'A polygonal lasso produces the same selection outline after closing.' },
    {
      slug: 'marquee-selection',
      relation: 'Rectangle and ellipse marquees supply selection geometry; ants display its boundary.'
    }
  ],
  sources: [
    {
      label: 'Photoshop selection basics and marquee tools',
      href: 'https://helpx.adobe.com/photoshop/desktop/make-selections/get-started-selections/make-selections-with-marquee-tools.html'
    },
    { label: 'GIMP selection boundary', href: 'https://docs.gimp.org/3.0/en/gimp-image-window-quick-mask-button.html' },
    {
      label: 'GIMP configurable marching-ants speed',
      href: 'https://docs.gimp.org/3.0/en/gimp-prefs-image-window.html'
    },
    { label: 'Krita selections and display modes', href: 'https://docs.krita.org/en/user_manual/selections.html' }
  ],
  implementations: [
    { label: 'Boolean mask and boundary rings', path: 'apps/ui-reference/features/marching-ants/selection.ts' }
  ],
  story: async (play) => {
    await play.drag({ part: 'canvas', x: 0.62, y: 0.76 }, { from: { part: 'canvas', x: 0.18, y: 0.2 } });
    await play.frame('A rectangle selects image pixels; complementary dashes stay legible across light and dark.');
    play.keys('Shift');
    await play.drag({ part: 'canvas', x: 0.86, y: 0.68 }, { from: { part: 'canvas', x: 0.48, y: 0.27 } });
    play.keys();
    await play.frame('Shift adds an ellipse. Only the union boundary remains, with no internal seam.');
    play.keys('Alt');
    await play.drag({ part: 'canvas', x: 0.51, y: 0.6 }, { from: { part: 'canvas', x: 0.3, y: 0.37 } });
    play.keys();
    await play.frame('Alt subtracts an ellipse, creating a separate animated inner ring.');
    play.keys('Shift');
    await play.drag({ part: 'canvas', x: 0.9, y: 0.9 }, { from: { part: 'canvas', x: 0.77, y: 0.78 } });
    play.keys();
    await play.frame('Another addition creates a disconnected island with its own ring.');
    await play.moveTo({ part: 'canvas', x: 0.5, y: 0.5 });
    await play.wheel(-200);
    await play.frame('The picture and selection enlarge; dash length and marching speed stay in screen pixels.');
    await play.wait(1200);
  }
});
