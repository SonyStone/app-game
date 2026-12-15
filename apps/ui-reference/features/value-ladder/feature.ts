import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Value ladder',
  summary: 'Press a number, choose a precision row vertically, then slide sideways to change the value in ticks.',
  aliases: [
    { name: 'Precision ladder', where: 'Numeric editors' },
    { name: 'Numeric ladder', where: "Houdini's value ladder" },
    { name: 'Stepped scrubber' },
    { name: 'MMB ladder', where: 'Middle mouse button workflows' }
  ],
  misnomers: [
    'number popup with increments',
    'drag up for bigger steps',
    'vertical precision slider',
    'лестница точности',
    'число с выбором шага',
    'тяни вверх для грубой настройки'
  ],
  tags: [
    'value-input',
    'workspace',
    'overlay',
    'gesture:scrub',
    'gesture:press-drag-release',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'inspector', name: 'Inspector', role: 'Bounds the compact property editor and its popup.' },
    { part: 'position', name: 'Position field', role: 'Press to open, or Tab to type an exact bounded value.' },
    { part: 'scale', name: 'Scale field', role: 'A second bounded number, from zero to one hundred.' },
    { part: 'ladder', name: 'Precision ladder', role: 'Five vertical rows of increments around the press.' },
    { part: 'step-', name: 'Precision rows', role: '100, 10, 1, 0.1 and 0.01 units per horizontal tick.' },
    {
      part: 'live',
      name: 'Live preview',
      role: 'Keeps the current value visible beside the popup. Shown on the feature page; hidden in previews.'
    },
    {
      part: 'saved',
      name: 'Committed value',
      role: 'Updates on release; stays fixed throughout the preview. Shown on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'ladder',
      when: 'press and scrub',
      property: 'position and row highlight',
      change: 'Appears immediately; selection follows vertical pointer position',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Apply increments to accumulated movement.',
      why: 'Switching precision must not rescale changes already made.'
    },
    {
      rule: 'Consume complete 10 px ticks symmetrically.',
      why: 'Small moves accumulate and leftward motion has the same threshold as rightward motion.'
    },
    {
      rule: 'Clamp each live value and restore on cancel.',
      why: 'Declared bounds must apply, and Escape or a cancelled pointer must discard the preview.'
    },
    {
      rule: 'Capture and match the initiating pointer.',
      why: 'The gesture continues outside the field without accepting another finger or a neighbouring scripted pointer.'
    },
    {
      rule: 'Clamp the ladder inside the available box.',
      why: 'Edge presses must leave every precision row visible. Recompute selection after shifting the popup.'
    }
  ],
  related: [
    {
      slug: 'scrub-number',
      relation: 'The simpler one-row form adjusts numbers with a sideways drag without a discrete precision popup.'
    }
  ],
  sources: [
    {
      label: 'Workspace precision drag input and primary-button companion',
      href: '/packages/ui-components-examples/breadcrumbs/number-precision-drag-input.tsx',
      author: 'this workspace'
    }
  ],
  implementations: [
    { label: 'Headless ladder used here', path: 'apps/ui-reference/features/value-ladder/createValueLadder.ts' },
    {
      label: 'Original input binding and pen/touch button',
      path: 'packages/ui-components-examples/breadcrumbs/number-precision-drag-input.tsx'
    }
  ],
  story: async (play) => {
    await play.frame('Two numeric fields, each with a saved value.');
    await play.moveTo('position');
    play.down();
    await play.frame('Press the number to reveal the precision ladder.');
    await play.moveTo('step-1', { durationMs: 450 });
    await play.moveTo({ part: 'step-1', x: 1.3 }, { durationMs: 600 });
    await play.frame('Move up to 10, then slide right for coarse changes.');
    await play.moveTo({ part: 'step-3', x: 1.3 }, { durationMs: 500 });
    await play.moveTo({ part: 'step-3', x: 2 }, { durationMs: 600 });
    await play.frame('Move down to 0.1 and slide for fine changes; earlier changes keep their precision.');
    play.up();
    await play.frame('Release keeps the result and updates Saved once.');
    await play.moveTo('scale');
    play.down();
    await play.moveTo({ part: 'step-2', x: 1.5 }, { durationMs: 600 });
    await play.press('Escape');
    play.up();
    await play.frame('Escape cancels the second gesture and restores its initial scale.');
  }
});
