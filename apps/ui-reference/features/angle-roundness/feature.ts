import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Angle and roundness control',
  summary:
    'Rotate an arrow to orient a brush tip, then pull its side handles along the rotated minor axis to flatten it.',
  aliases: [
    { name: 'Brush tip shape control', where: 'Photoshop Brush Settings' },
    { name: 'Ellipse manipulator' },
    { name: 'Orientation-and-aspect gizmo' }
  ],
  misnomers: [
    'oval with draggable dots',
    'brush angle circle',
    'squash and rotate brush',
    'кружок для поворота кисти',
    'сплющить овал кисти',
    'ручки угла и формы'
  ],
  tags: [
    'canvas',
    'workspace',
    'value-input',
    'gesture:rotate',
    'gesture:resize',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'gizmo', name: 'Orientation plane', role: 'A 160 px plane with a fixed centre and major radius.' },
    { part: 'ellipse', name: 'Tip outline', role: 'Shows the brush aspect ratio at its current angle.' },
    { part: 'angle-handle', name: 'Rotation arrow', role: 'Drag around the centre to set counterclockwise degrees.' },
    {
      part: 'roundness-top',
      name: 'Upper minor-axis handle',
      role: 'Projects pointer movement onto the rotated minor axis.'
    },
    {
      part: 'roundness-bottom',
      name: 'Lower minor-axis handle',
      role: 'Changes the same percentage from the opposite side.'
    },
    { part: 'readouts', name: 'Numeric readouts', role: 'Shows angle and roundness without rounding ambiguity.' },
    {
      part: 'brush-preview',
      name: 'Brush tip impression',
      role: 'A GPU tip stamp and dab stroke sharing the exact angle and roundness.'
    }
  ],
  motion: [
    {
      part: 'ellipse',
      when: 'drag',
      property: 'rotation and minor radius',
      change: '0–359 degrees and 1–100% of the major radius',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'brush-preview',
      when: 'drag',
      property: 'GPU tip geometry',
      change: 'Stamp angle and minor radius follow the live values',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Project onto the rotated minor axis.',
      why: 'Screen Y alone stops working as soon as the brush rotates. Use dx·sin(angle) + dy·cos(angle), then its absolute magnitude.'
    },
    {
      rule: 'Own a pointerId until release or cancellation.',
      why: 'Another finger, pen or gallery story must not move or end the drag.'
    },
    {
      rule: 'Restore the starting values on cancellation.',
      why: 'Pointer cancellation, lost capture, blur and Escape must not leave a half-finished edit.'
    },
    {
      rule: 'Keep a minimum usable plane and separate thin-ellipse targets.',
      why: 'The source defaults to 64 px with 60 px targets. Here a 160 px plane, 24 px targets and a 16 px minimum handle radius avoid overlap even at 1%. Preserve the grab offset so separated handles do not jump.'
    },
    {
      rule: 'Provide focusable keyboard sliders.',
      why: 'Pointer-only arrows and dots cannot be adjusted without precise dragging.'
    }
  ],
  related: [
    {
      slug: 'adjust-hud',
      relation: 'Adjusts brush size and hardness with a drag rather than tip orientation and aspect.'
    },
    { slug: 'transform-box', relation: 'Resizes and rotates selected content rather than a normalized brush tip.' }
  ],
  sources: [{ label: 'ABR viewer brush detail control', href: '/abr-viewer', author: 'this workspace' }],
  implementations: [
    { label: 'Headless control', path: 'apps/ui-reference/features/angle-roundness/createAngleRoundness.ts' },
    {
      label: 'Original brush control',
      path: 'apps/abr-viewer/src/features/brush-detail/components/editable-input-components/AngleRoundnessControl.tsx'
    }
  ],
  story: async (play) => {
    await play.moveTo('angle-handle');
    await play.press('Home');
    await play.moveTo('roundness-bottom');
    await play.press('End');
    await play.frame('Start with a circular tip, angle 0° and roundness 100%.');
    await play.moveTo('angle-handle');
    play.down();
    await play.moveTo({ part: 'gizmo', x: 0.8, y: 0.2 }, { durationMs: 900 });
    play.up();
    await play.frame('Rotate the arrow to 45°. The ellipse and impression rotate together.');
    await play.moveTo('roundness-bottom');
    play.down();
    await play.moveTo({ part: 'gizmo', x: 0.64, y: 0.64 }, { durationMs: 700 });
    await play.frame('Pull the handle diagonally inward along the rotated minor axis.');
    await play.moveTo({ part: 'gizmo', x: 0.57, y: 0.57 }, { durationMs: 700 });
    play.up();
    await play.frame('The flattened tip stays at 45°. Roundness uses projected distance, not screen Y.');
    await play.wait(800);
  }
});
