import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Drag-to-adjust brush HUD',
  summary: 'Hold Ctrl+Alt and drag on the canvas to adjust brush size and opacity around a fixed anchor.',
  aliases: [
    { name: 'On-canvas brush resize', where: 'Photoshop Alt+right-drag on Windows, Control+Option drag on macOS' },
    { name: 'Heads-up brush size' },
    { name: 'Modifier drag adjust', where: 'Paint Ctrl+Alt or Cmd+Option drag' }
  ],
  misnomers: [
    'resize brush without opening settings',
    'circle that grows when dragging',
    'hold keys and drag brush size',
    'менять размер кисти на холсте',
    'кружок размера кисти',
    'зажать клавиши и тянуть кисть'
  ],
  tags: [
    'canvas',
    'workspace',
    'hud',
    'overlay',
    'value-input',
    'gesture:drag',
    'gesture:resize',
    'input:mouse',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'canvas', name: 'Adjustment surface', role: 'Accepts a primary-button drag with Ctrl+Alt or Cmd+Option.' },
    {
      part: 'cursor',
      name: 'Brush outline cursor',
      role: 'Shows the brush diameter while hovering before adjustment.'
    },
    { part: 'hud', name: 'Anchored HUD', role: 'Stays at the original contact and reports size and opacity.' },
    {
      part: 'disc',
      name: 'Brush preview',
      role: 'DOM footprint over the GPU dab; diameter and ink opacity track both axes simultaneously.'
    },
    { part: 'controls', name: 'Alternative inputs', role: 'Labelled sliders offer touch and keyboard adjustment.' }
  ],
  motion: [
    {
      part: 'disc',
      when: 'drag horizontally',
      property: 'width, height',
      change: 'Size ×2 per 120 CSS px, preview capped at 160 px',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'disc',
      when: 'drag vertically',
      property: 'opacity',
      change: 'Up increases opacity; 250 CSS px spans 0–1',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Always calculate from the contact snapshot.',
      why: 'Incremental clamping loses the original value. Returning to the anchor must restore both values even after reaching a limit.'
    },
    {
      rule: 'Do not lock to the dominant axis.',
      why: 'Paint changes both size and opacity on a diagonal drag. An axis lock would change the interaction.'
    },
    {
      rule: 'Treat interruption as ending, not undo.',
      why: 'Paint retains live values on pointercancel, lost capture and blur. Its adjustment API has no rollback command.'
    },
    {
      rule: 'Keep the HUD fixed and bound the preview diameter.',
      why: 'A moving anchor prevents a reliable return; an enormous preview can cover the canvas.'
    },
    {
      rule: 'Match pointer ids and release capture on disposal.',
      why: 'Other fingers or neighbouring preview stories must not move or end this adjustment.'
    }
  ],
  related: [
    { slug: 'preset-grid', relation: 'Touch users can choose a brush preset instead of holding keyboard modifiers.' },
    {
      slug: 'scrub-number',
      relation: 'Brush inspector fields offer drag or exact numeric entry without an on-canvas modifier gesture.'
    },
    { slug: 'nonlinear-slider', relation: 'Also maps motion exponentially so a broad value range stays reachable.' }
  ],
  sources: [{ label: 'Paint brush adjustment and HUD', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Headless two-axis extraction', path: 'apps/ui-reference/features/adjust-hud/createDragAdjust.ts' },
    { label: 'Paint brush adjustment', path: 'apps/paint/src/features/brush/createBrushAdjust.ts' },
    { label: 'Paint anchored brush HUD', path: 'apps/paint/src/features/brush/BrushAdjustHud.tsx' },
    { label: 'Paint contact and interruption lifecycle', path: 'packages/paint-core/src/input.ts' }
  ],
  story: async (play) => {
    await play.moveTo({ part: 'canvas', x: 0.42, y: 0.52 });
    await play.frame('Hover shows the current brush outline.');
    play.keys('Control', 'Alt');
    play.down();
    await play.frame('Ctrl+Alt contact fixes the anchor at 32 px and 65%.');
    await play.moveTo({ part: 'canvas', x: 0.76, y: 0.52 }, { durationMs: 650 });
    await play.frame('Dragging right grows size exponentially; the HUD stays at the anchor.');
    await play.moveTo({ part: 'canvas', x: 0.76, y: 0.25 }, { durationMs: 650 });
    await play.frame('Moving up increases opacity while the larger size is retained.');
    await play.moveTo({ part: 'canvas', x: 0.42, y: 0.52 }, { durationMs: 800 });
    await play.frame('Returning to the anchor restores 32 px and 65%, even after clamping.');
    play.up();
    play.keys();
    await play.wait(250);
    await play.frame('Release hides the HUD. Sliders remain available without modifier keys.');
  }
});
