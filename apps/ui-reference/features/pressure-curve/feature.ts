import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Pressure curve editor',
  summary: 'Reshape how pen pressure becomes brush output by adding and dragging points on a monotone curve.',
  aliases: [
    { name: 'Pressure curve', where: 'Clip Studio Paint, Krita' },
    { name: 'Tablet pressure settings', where: 'Wacom' },
    { name: 'Curve editor' },
    { name: 'Transfer curve' },
    { name: 'Curves' }
  ],
  misnomers: [
    'pen sensitivity graph',
    'make the pen softer',
    'bend the pressure line',
    'brush pressure dots',
    'график нажима пера',
    'настроить чувствительность стилуса',
    'кривая давления',
    'точки на линии нажима'
  ],
  tags: [
    'canvas',
    'value-input',
    'workspace',
    'gesture:drag',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    {
      part: 'graph',
      name: 'Pressure graph',
      role: 'Raw pressure across, mapped output upwards, with a dashed identity diagonal.'
    },
    {
      part: 'histogram',
      name: 'Measured pressure histogram',
      role: 'Counts the most recent 512 test samples in 24 bins; empty until drawing.'
    },
    {
      part: 'curve',
      name: 'Transfer curve',
      role: 'Monotone cubic interpolation through editable points, constant outside the endpoints.'
    },
    { part: 'point', name: 'Control point', role: '44 px target; both coordinates move, including the endpoints.' },
    {
      part: 'marker',
      name: 'Live pressure marker',
      role: 'Shows raw input and mapped output during contact with the test strip.'
    },
    {
      part: 'test-strip',
      name: 'Test strip',
      role: 'Draw a stroke with mapped thickness; existing dots update when the curve changes.'
    },
    { part: 'readout', name: 'Status readout', role: 'Reports live pressure, point count or pending removal.' },
    { part: 'reset', name: 'Reset', role: 'Restores linear response and clears test measurements.' }
  ],
  motion: [
    {
      part: 'point',
      when: 'drag',
      property: 'left, top',
      change: 'Follows pointer within neighbour constraints',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'marker',
      when: 'pen contact',
      property: 'left, top',
      change: 'Tracks measured pressure and its mapped output',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Constrain both coordinates between neighbours.',
      why: 'Crossing points or falling output makes pressure unpredictable. Keep at least 2% between inputs.'
    },
    {
      rule: 'Use monotone interpolation.',
      why: 'A generic cubic spline may overshoot or fall even when its control points rise.'
    },
    {
      rule: 'Measure hit areas in screen pixels.',
      why: 'Scaling a graph-space radius down to a gallery tile makes a fingertip target too small.'
    },
    {
      rule: 'Keep endpoints movable and undeletable.',
      why: 'They control the activation threshold, minimum output and maximum output.'
    },
    {
      rule: 'Track the initiating pointer and clean up listeners.',
      why: 'Another finger or adjacent scripted preview must not move or finish this gesture.'
    },
    {
      rule: 'Show a marker even at zero pressure.',
      why: 'Zero is a valid sample; truthiness hides the point at the threshold.'
    },
    {
      rule: 'Avoid Bézier handles on tablets.',
      why: 'They double the number of small targets without helping pressure calibration.'
    }
  ],
  related: [
    { slug: 'scrub-number', relation: 'Adjusts a scalar value directly; this graph edits a whole transfer function.' }
  ],
  sources: [{ label: 'Paint pressure calibration', href: '/paint/pressure.html', author: 'this workspace' }],
  implementations: [
    {
      label: 'Headless point editing used here',
      path: 'apps/ui-reference/features/pressure-curve/createCurvePoints.ts'
    },
    { label: 'Original tablet editor', path: 'packages/pressure-calibration/src/PressureCurveEditor.tsx' },
    { label: 'Guided calibration', path: 'packages/pressure-calibration/src/PressureCalibration.tsx' },
    { label: 'Shared monotone pressure model', path: 'packages/paint-core/src/pressureCurve.ts' }
  ],
  story: async (play) => {
    await play.frame('Start with a linear pressure response.');
    await play.click({ part: 'graph', x: 0.5, y: 0.5 });
    await play.drag({ part: 'graph', x: 0.5, y: 0.22 }, { from: { part: 'point', nth: 1 }, durationMs: 700 });
    await play.frame('Raise the midpoint: half pressure now gives a fuller stroke.');
    play.use('pen');
    await play.moveTo({ part: 'test-strip', x: 0.1, y: 0.45 });
    play.pressure(0.15);
    play.down();
    for (const [x, pressure] of [
      [0.3, 0.35],
      [0.5, 0.6],
      [0.7, 0.85]
    ] as const) {
      await play.moveTo({ part: 'test-strip', x, y: 0.45 }, { durationMs: 300 });
      play.pressure(pressure);
    }

    await play.moveTo({ part: 'test-strip', x: 0.85, y: 0.45 }, { durationMs: 200 });
    await play.frame('Draw with the pen, pressing harder: the live dot follows the edited curve.');
    play.up();
    play.pressure(0.5);
    await play.frame('The histogram records measured pressure; the test stroke keeps its mapped thickness.');
    play.use('mouse');
    await play.drag({ part: 'graph', x: 0.5, y: -0.5 }, { from: { part: 'point', nth: 1 }, durationMs: 700 });
    await play.frame('Drag an inner point off the graph and release to remove it.');
    await play.wait(600);
  }
});
