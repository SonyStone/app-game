import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Canvas pan and zoom',
  summary: 'Move a document under the viewport, zoom around the cursor, or pinch and twist around a moving midpoint.',
  aliases: [
    { name: 'Pinch to zoom', where: 'Touch interfaces' },
    { name: 'Zoom to cursor', where: 'Graphics editors' },
    { name: 'Hand tool', where: 'Drawing and map editors' },
    { name: 'Direct-manipulation viewport' },
    { name: 'Infinite canvas navigation' }
  ],
  misnomers: [
    'grab the paper and move it',
    'zoom where my mouse is',
    'two fingers turn the canvas',
    'move around the big drawing',
    'перетаскивать холст',
    'приблизить под курсором',
    'двумя пальцами крутить картинку'
  ],
  tags: [
    'canvas',
    'workspace',
    'navigation',
    'gesture:drag',
    'gesture:pinch',
    'gesture:rotate',
    'gesture:multi-finger',
    'input:mouse',
    'input:touch',
    'input:keyboard'
  ],
  parts: [
    {
      part: 'viewport',
      name: 'Viewport',
      role: 'Clips the document and receives navigation input.',
      phrase: 'the window onto the canvas'
    },
    { part: 'document', name: 'Document layer', role: 'The artwork and text share a translation, scale and rotation.' },
    {
      part: 'controls',
      name: 'Navigation controls',
      role: 'Fit, actual size and zoom buttons provide single-pointer alternatives.'
    },
    { part: 'readout', name: 'View readout', role: 'Shows scale and rotation without changing document geometry.' }
  ],
  motion: [
    {
      part: 'document',
      when: 'pan, wheel or pinch',
      property: 'transform: translate, scale, rotate',
      change: 'Follows input immediately; scale stays between 0.05 and 8.',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep the document anchor beneath the moving centroid.',
      why: 'Changing only scale makes the drawing slide away from the fingers or cursor, especially at a zoom clamp.'
    },
    {
      rule: 'Rebase when fingers enter or leave.',
      why: 'The new centroid and distance have a different origin. Continuing the old gesture causes a jump.'
    },
    {
      rule: 'Track admitted pointer IDs and handle cancellation.',
      why: 'An unrelated finger or another preview must never finish this gesture. Lost capture and blur must release it.'
    },
    {
      rule: 'Separate tool input from navigation.',
      why: 'Paint never pans with a pen and takes a component finger back when the second arrives. The demo reserves the pen and makes the whole document a hand tool.'
    },
    {
      rule: 'Normalize wheel units and handle Ctrl-wheel pinch.',
      why: 'Line and page events are not pixels; trackpad pinch needs a larger gain. Wheel listeners must be non-passive to stop page scrolling.'
    },
    {
      rule: 'Do not add an unlabelled fling.',
      why: 'None of these sources implements inertia. This demo stops as soon as input ends.'
    }
  ],
  related: [
    { slug: 'minimap', relation: 'An overview can reposition the same camera across a large document.' },
    { slug: 'navigation-puck', relation: 'A separate control steers the view without grabbing document content.' },
    { slug: 'transform-box', relation: 'Changes selected object geometry; viewport navigation changes only the view.' }
  ],
  sources: [
    { label: 'SVG editor viewport', href: '/solid-svg-editor', author: 'this workspace' },
    { label: 'PSD viewer', href: '/psd-viewer', author: 'this workspace' },
    { label: 'Tanki map editor', href: '/tanki', author: 'this workspace' },
    { label: 'Paint component canvas', href: '/paint', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Headless extraction used here', path: 'apps/ui-reference/features/pan-zoom/createViewport.ts' },
    {
      label: 'Touch anchor, rotation, rebasing and wheel units',
      path: 'apps/solid-svg-editor/src/features/viewport/createViewportInteractions.ts'
    },
    {
      label: 'Pen reservation and component finger takeover',
      path: 'apps/paint-lab/src/component-canvas/createCanvasGestures.ts'
    }
  ],
  story: async (play) => {
    await play.frame('Fit shows the whole document artwork.');
    await play.drag(
      { part: 'viewport', x: 0.65, y: 0.6 },
      { from: { part: 'viewport', x: 0.4, y: 0.4 }, durationMs: 700 }
    );
    await play.frame('Drag the hand tool: the artwork and text move together.');
    await play.moveTo({ part: 'viewport', x: 0.35, y: 0.4 });
    await play.wheel(-220);
    await play.frame('Wheel zoom enlarges the document around the cursor anchor.');
    await play.click('fit');
    await play.pinch('viewport', { scale: 1.35, rotate: 25, pan: { x: 12, y: 8 }, durationMs: 1100 });
    await play.frame('Two fingers spread, twist and pan around their moving midpoint.');
    await play.wait(350);
    await play.frame('Lift both fingers: the view stops immediately, with no inertia.');
  }
});
