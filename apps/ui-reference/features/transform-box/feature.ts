import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Transform box',
  summary: 'Resize a selected shape from its opposite anchor, move it, or turn it around its centre.',
  aliases: [
    { name: 'Free transform', where: 'Photoshop' },
    { name: 'Bounding box handles' },
    { name: 'Selection handles' },
    { name: 'Resize-and-rotate handles' },
    { name: 'Transform gizmo', where: '2D editors' }
  ],
  misnomers: [
    'little squares around a shape',
    'drag the corner to make it bigger',
    'rotation lollipop',
    'рамка с квадратиками',
    'ручки изменения размера',
    'повернуть фигуру за кружок'
  ],
  tags: [
    'workspace',
    'canvas',
    'selection',
    'gesture:drag',
    'gesture:resize',
    'gesture:rotate',
    'input:mouse',
    'input:touch',
    'input:pen'
  ],
  parts: [
    { part: 'canvas', name: 'Canvas', role: 'Holds two selectable shapes and receives Escape.' },
    { part: 'shape', name: 'Shape', role: 'Select an unselected shape; drag the selected body to move.' },
    { part: 'box', name: 'Bounding box', role: 'Follows the selected oriented rectangle.' },
    { part: 'handle-se', name: 'Corner handle', role: 'Scales both axes while the opposite corner stays fixed.' },
    {
      part: 'handle-e',
      name: 'Midpoint handle',
      role: 'Scales one axis; hidden on edges shorter than 24 screen pixels.'
    },
    {
      part: 'rotate',
      name: 'Rotation knob',
      role: 'Sits 28 screen pixels above the box and rotates around its centre.'
    },
    {
      part: 'saved',
      name: 'Commit count',
      role: 'Feature-page count that changes once on a completed gesture; hidden in previews.'
    },
    {
      part: 'cancel',
      name: 'Cancel',
      role: 'Feature-page control that restores the current gesture snapshot, like Escape.'
    }
  ],
  motion: [
    {
      part: 'box',
      when: 'drag',
      property: 'transform and size',
      change: 'Follows the pointer without easing',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Calculate every preview from the press snapshot.',
      why: 'Repeatedly transforming the preview accumulates scaling and rotation errors.'
    },
    {
      rule: 'Clamp scale ratios to 0.02–50.',
      why: 'Crossing the opposite anchor must not mirror the shape or reach zero size.'
    },
    {
      rule: 'Keep handle dimensions in screen pixels.',
      why: 'Zoom must not shrink hit targets. Resolve knob, corners and midpoints before testing the shape.'
    },
    {
      rule: 'Keep one pointer and one undo boundary per gesture.',
      why: 'Other fingers or nearby stories must not finish a drag. Cancellation must restore the snapshot.'
    },
    {
      rule: 'Adapt document hierarchy before applying transforms.',
      why: 'The SVG editor excludes selected descendants and conjugates world transforms through invertible parent matrices, skipping singular parents.'
    },
    {
      rule: 'Do not silently turn Shift into aspect-ratio lock.',
      why: 'The sources constrain movement and snap rotation; independent resize axes remain independent.'
    }
  ],
  related: [
    {
      slug: 'marquee-selection',
      relation: 'Chooses objects before transforming them; empty space here does not draw a marquee.'
    },
    { slug: 'pan-zoom', relation: 'Changes the view while handle dimensions stay constant in screen pixels.' }
  ],
  sources: [
    { label: 'SVG editor transform selection', href: '/solid-svg-editor', author: 'this workspace' },
    { label: 'Tanki map editor handles', href: '/tanki', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Headless box controller', path: 'apps/ui-reference/features/transform-box/createTransformBox.ts' },
    {
      label: 'World transforms and opposite anchors',
      path: 'apps/solid-svg-editor/src/features/selection/transform-selection.ts'
    },
    {
      label: 'Gesture transactions and cancellation',
      path: 'apps/solid-svg-editor/src/features/viewport/createViewportInteractions.ts'
    },
  ],
  story: async (play) => {
    await play.click({ part: 'shape', nth: 1 });
    await play.frame('Select a shape to reveal its bounding box and rotation knob.');
    await play.click({ part: 'shape', nth: 0 });
    await play.moveTo('handle-se');
    play.down();
    await play.moveTo({ part: 'canvas', x: 0.59, y: 0.68 });
    await play.frame('Drag the bottom-right corner: the opposite corner stays fixed.');
    play.up();
    await play.wait(100);
    await play.frame('Release commits the entire resize once.');
    play.keys('Shift');
    await play.drag({ part: 'canvas', x: 0.6, y: 0.18 }, { from: 'rotate' });
    play.keys();
    await play.frame('Hold Shift while turning the knob to snap rotation in 15° steps.');
    await play.moveTo('handle-se');
    play.down();
    await play.moveTo({ part: 'canvas', x: 0.64, y: 0.66 });
    await play.frame('Another resize is only a preview until release.');
    await play.press('Escape');
    play.up();
    await play.frame('Escape restores the snapshot.');
  }
});
