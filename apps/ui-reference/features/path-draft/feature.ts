import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Click-to-draw polygon',
  summary: 'Click corners with a live closing edge and fill, then finish a polygonal selection or a filled shape.',
  aliases: [
    { name: 'Polygon tool', where: 'Map and vector editors' },
    { name: 'Rubber-band drafting', where: 'CAD' },
    { name: 'Lasso polygon', where: 'Image editors' }
  ],
  misnomers: [
    'draw a shape one click at a time',
    'line follows the mouse between clicks',
    'join the dots to close a shape',
    'рисовать многоугольник по точкам',
    'замкнуть контур кликом по первой точке'
  ],
  tags: [
    'selection',
    'canvas',
    'workspace',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  variants: [
    {
      id: 'polygonal-lasso',
      name: 'Polygonal lasso',
      note: 'Photoshop-style first-corner or double-click finish and Delete undo. GIMP keeps an editable preliminary selection; Krita uses right-click undo. Enter and the filled closing preview are demo additions.',
      story: lassoStory
    },
    {
      id: 'polygon-tool',
      name: 'Polygon tool',
      note: 'QGIS-style filled rubber band and right-click finish; first-corner, double-click and Enter are retained conveniences from the Tanki-style draft.',
      story: polygonStory
    }
  ],
  parts: [
    { part: 'canvas', name: 'Drawing area', role: 'Receives primary pointer presses and scoped keyboard commands.' },
    {
      part: 'draft',
      name: 'Open outline',
      role: 'Connects the placed corners while two preview edges complete the tentative polygon.'
    },
    { part: 'rubber-band', name: 'Rubber-band segment', role: 'Connects the last corner to the current pointer.' },
    {
      part: 'first-corner',
      name: 'Closing corner',
      role: 'Closes after three corners when pressed within 12 screen pixels.'
    },
    { part: 'corner', name: 'Placed corner', role: 'A vertex retained until undone or discarded.' },
    {
      part: 'closing-edge',
      name: 'Closing edge',
      role: 'Connects the pointer back to the first corner throughout drafting.'
    },
    {
      part: 'preview-fill',
      name: 'Preview fill',
      role: 'Faintly fills the tentative polygon, including its pointer endpoint.'
    },
    {
      part: 'selection',
      name: 'Marching ants selection',
      role: 'Animated black and white dashes, with no object fill, after a lasso closes.'
    },
    { part: 'completed', name: 'Completed polygon', role: 'A filled shape object in the polygon-tool variant.' },
    { part: 'hint', name: 'Draft status', role: 'Reports corner count and available keyboard commands.' }
  ],
  motion: [
    {
      part: 'selection',
      when: 'lasso finish',
      property: 'stroke-dashoffset',
      change: 'One 8 px period, paused when hidden or reduced motion is requested',
      durationMs: 800,
      easing: 'linear'
    },
    {
      part: 'rubber-band',
      when: 'pointer move',
      property: 'endpoint',
      change: 'Last corner to pointer, immediately',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Preview both moving edges and the enclosed area.',
      why: 'An open polyline conceals the final polygon until commit.'
    },
    {
      rule: 'Keep selections distinct from shape objects.',
      why: 'A lasso selects existing image pixels; it does not paint a polygon onto the picture.'
    },
    {
      rule: 'Measure closing distance in screen coordinates.',
      why: 'A 12 px target must remain equally easy to hit at every zoom level.'
    },
    {
      rule: 'Handle the second double-click press before appending a vertex.',
      why: 'The first press already added the final corner. Appending twice makes a duplicate edge.'
    },
    {
      rule: 'Require at least three corners to commit.',
      why: 'Enter or a double-click on a short draft discards it without producing a polygon.'
    },
    {
      rule: 'Own editing keys only while a draft exists.',
      why: 'Backspace, Escape and Enter should bubble to the surrounding editor otherwise.'
    },
    {
      rule: 'Reset click history after finishing, cancellation and undo.',
      why: 'An old click must not finish a newly started draft.'
    }
  ],
  related: [
    { slug: 'marching-ants', relation: 'The completed lasso uses this animated selection boundary.' },
    {
      slug: 'marquee-selection',
      relation: 'A dragged rectangle selects in one gesture; this outline accumulates separate presses.'
    },
    { slug: 'pan-zoom', relation: 'Supplies the document-to-screen conversion used by the closing hit test.' },
    { slug: 'transform-box', relation: 'Edits completed geometry rather than placing its initial corners.' }
  ],
  sources: [
    {
      label: 'Photoshop Polygonal Lasso manual',
      href: 'https://helpx.adobe.com/photoshop/desktop/make-selections/freehand-selections/draw-straight-edged-segments-of-a-selection-border.html'
    },
    { label: 'GIMP Free Selection manual', href: 'https://docs.gimp.org/3.0/en/gimp-tool-free-select.html' },
    {
      label: 'Krita Polygonal Selection manual',
      href: 'https://docs.krita.org/en/reference_manual/tools/polygonal_select.html'
    },
    {
      label: 'QGIS digitizing and rubber-band preview',
      href: 'https://docs.qgis.org/3.40/en/docs/user_manual/working_with_vector/editing_geometry_attributes.html#adding-features'
    }
  ],
  implementations: [
    { label: 'Shared ants animation', path: 'apps/ui-reference/features/marching-ants/Ants.module.css' },
    { label: 'Headless polygon draft', path: 'apps/ui-reference/features/path-draft/createPolygonDraft.ts' },
  ],
  story: lassoStory
});

/** The default preview closes into a selection over both light and dark picture areas. */
async function lassoStory(play: Parameters<NonNullable<import('../../src/feature').Feature['story']>>[0]) {
  await play.click({ part: 'canvas', x: 0.2, y: 0.22 });
  await play.click({ part: 'canvas', x: 0.75, y: 0.25 });
  await play.moveTo({ part: 'canvas', x: 0.8, y: 0.72 });
  await play.frame('The pointer previews both moving edges and a faint filled triangle.');
  await play.wait(500);
  await play.click();
  await play.click({ part: 'canvas', x: 0.25, y: 0.78 });
  await play.moveTo({ part: 'canvas', x: 0.12, y: 0.48 });
  await play.frame('The closing edge returns from the pointer to the first corner.');
  await play.click('first-corner');
  await play.frame('Closing creates a selection: black and white ants cross light and dark image regions.');
  await play.wait(1000);
  await play.click({ part: 'canvas', x: 0.35, y: 0.35 });
  await play.click({ part: 'canvas', x: 0.65, y: 0.4 });
  await play.press('Delete');
  await play.frame('Delete removes the latest draft corner without changing the existing selection.');
  await play.press('Escape');
  await play.frame('Escape cancels the new draft; the selection remains.');
  await play.wait(800);
}

/** A polygon object keeps its fill after the QGIS-style right-click finish. */
async function polygonStory(play: Parameters<typeof lassoStory>[0]) {
  await play.click({ part: 'canvas', x: 0.2, y: 0.22 });
  await play.click({ part: 'canvas', x: 0.75, y: 0.25 });
  await play.moveTo({ part: 'canvas', x: 0.8, y: 0.72 });
  await play.frame('The rubber band previews a filled polygon before the next corner is placed.');
  await play.click();
  await play.click({ part: 'canvas', x: 0.25, y: 0.78 });
  await play.click(undefined, { button: 'secondary' });
  await play.frame('Right-click finishes a filled shape object, with a solid outline instead of ants.');
  await play.wait(1000);
}
