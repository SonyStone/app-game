import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Nonlinear slider',
  summary: 'Give small brush sizes more track travel while keeping a 1–5000 px range and exact numeric entry.',
  aliases: [
    { name: 'Logarithmic slider', where: 'Common approximation; this curve is piecewise linear' },
    { name: 'Perceptual slider' },
    { name: 'Piecewise slider' },
    { name: 'Brush size slider', where: 'Photoshop' }
  ],
  misnomers: [
    'slider with more room at the small end',
    'uneven slider',
    'brush size jumps at the end',
    'ползунок с нелинейной шкалой',
    'больше места для маленьких размеров',
    'ползунок размера кисти'
  ],
  tags: ['value-input', 'workspace', 'gesture:drag', 'input:mouse', 'input:touch', 'input:pen', 'input:keyboard'],
  parts: [
    { part: 'linear', name: 'Linear slider', role: 'Spreads 1–5000 px evenly across the track.' },
    { part: 'nonlinear', name: 'Piecewise slider', role: 'Allocates 50.5% of the track to 1–102 px.' },
    { part: 'linear-number', name: 'Linear value', role: 'Accepts an exact size with decimals.' },
    {
      part: 'nonlinear-number',
      name: 'Nonlinear value',
      role: 'Uses the inverse curve to place the thumb after typing.'
    },
    { part: 'preview', name: 'Brush dot', role: 'Shows diameter at the same 1:50 scale in both panels.' },
    {
      part: 'reset',
      name: 'Reset',
      role: 'Returns both sliders to 1 px before comparing travel. Shown on the feature page; hidden in previews.'
    },
    {
      part: 'hint',
      name: 'Comparison hint',
      role: 'Explains why the same drag produces different values. Shown on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'preview',
      when: 'input',
      property: 'width',
      change: 'Follows brush diameter immediately at 1:50 scale',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Require strictly increasing positions and values.',
      why: 'Duplicate coordinates, plateaus and reversals make the inverse ambiguous.'
    },
    {
      rule: 'Keep interpolation separate from snapping.',
      why: 'Rounding inside the inverse breaks exact typed-value positioning and mathematical round trips.'
    },
    { rule: 'Clamp after rounding to the value step.', why: 'A zero-anchored step can round beyond a curve endpoint.' },
    {
      rule: 'Display fractional values honestly.',
      why: 'The source number field rounds its display to integers even when its step is fractional. This demo preserves decimals.'
    },
    {
      rule: 'Expose the mapped value to assistive technology.',
      why: 'The native range stores track position, so aria-valuetext must say the brush size in pixels.'
    }
  ],
  related: [
    { slug: 'scrub-number', relation: 'Adjusts a number by dragging the field instead of a bounded track.' },
    {
      slug: 'pressure-curve',
      relation: 'Lets the user edit an input-to-output curve; this slider uses fixed breakpoints.'
    }
  ],
  sources: [{ label: 'ABR viewer brush size and spacing', href: '/abr-viewer', author: 'this workspace' }],
  implementations: [
    { label: 'Headless piecewise scale', path: 'apps/ui-reference/features/nonlinear-slider/createPiecewiseScale.ts' },
    {
      label: 'Original slider input',
      path: 'apps/abr-viewer/src/features/brush-detail/components/editable-input-components/NonLinearSliderInput.tsx'
    },
    { label: 'Recovered Photoshop curves', path: 'packages/abr-brush/src/sliderCurves.ts' }
  ],
  story: async (play) => {
    await play.frame('Both sliders start at 1 px and cover the same 1–5000 px range.');
    await play.drag({ part: 'linear', x: 0.25 }, { from: { part: 'linear', x: 0.06 }, durationMs: 800 });
    await play.frame('A short drag on the linear track already produces a large brush.');
    await play.drag({ part: 'nonlinear', x: 0.25 }, { from: { part: 'nonlinear', x: 0.06 }, durationMs: 800 });
    await play.frame('The same distance on the nonlinear track gives a much smaller brush.');
    await play.drag({ part: 'nonlinear', x: 0.5 }, { from: { part: 'nonlinear', x: 0.25 }, durationMs: 800 });
    await play.frame('Half the nonlinear track reaches about 100 px, leaving room for fine adjustment.');
    await play.drag({ part: 'nonlinear', x: 0.94 }, { from: { part: 'nonlinear', x: 0.5 }, durationMs: 900 });
    await play.frame('The final segment covers the large sizes up to 5000 px.');
    await play.wait(700);
  }
});
