import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Tooltip warm-up',
  summary: 'Pause for the first toolbar hint, then browse neighbouring controls without waiting again.',
  aliases: [
    { name: 'Tooltip delay group', where: 'Radix Tooltip Provider skipDelayDuration' },
    { name: 'Warm/cold tooltips' },
    { name: 'Tooltip grace period' },
    { name: 'Hover hints', where: 'Paint' }
  ],
  misnomers: [
    'first tooltip is slow then the others are fast',
    'tooltips remember that I am looking around',
    'hover help with shared delay',
    'первая подсказка с задержкой остальные сразу',
    'подсказки при наведении',
    'подсказки остывают после ухода'
  ],
  tags: [
    'overlay',
    'workspace',
    'input:mouse',
    'input:pen-hover',
    'input:hover-required',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'toolbar', name: 'Delay group', role: 'Four controls share one warm-up clock.' },
    { part: 'brush', name: 'First trigger', role: 'A cold hover waits 400 ms before opening.' },
    { part: 'eraser', name: 'Neighbour trigger', role: 'A warm hover opens with a zero-millisecond timeout.' },
    { part: 'select', name: 'Next trigger', role: 'Continues browsing without another cold delay.' },
    { part: 'layers', name: 'Last trigger', role: 'A press dismisses its hint without needing pointerleave.' },
    {
      part: 'hint',
      name: 'Hint card',
      role: 'Placeholder bars and a shortcut below the anchor, with the name and description exposed to assistive technology; ignores pointer hits.'
    },
    {
      part: 'status',
      name: 'Timing indicator',
      role: 'Reports warm/cold state on the feature page; hidden in previews.'
    },
    { part: 'away', name: 'Rest area', role: 'Leave the toolbar here for 300 ms to cool the group.' }
  ],
  motion: [
    {
      part: 'hint',
      when: 'cold hover',
      property: 'visibility',
      change: 'Hidden to visible after resting on a trigger',
      durationMs: 0,
      delayMs: 400,
      easing: 'linear'
    },
    {
      part: 'hint',
      when: 'warm hover',
      property: 'visibility',
      change: 'Switches to the next control without a dwell',
      durationMs: 0,
      delayMs: 0,
      easing: 'linear'
    },
    {
      part: 'hint',
      when: 'leave or press',
      property: 'visibility',
      change: 'Visible to hidden immediately; leaving starts a 300 ms cooldown',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Warm only after a hint actually opens.',
      why: 'Sweeping over unopened controls must not bypass the first dwell.'
    },
    {
      rule: 'Cancel pending timers on leave, press and disposal.',
      why: 'A hint must not appear after the pointer has left or the component has unmounted.'
    },
    {
      rule: 'Dismiss on any pointer press, in capture phase.',
      why: 'Chrome can lose pen hover and omit pointerleave. Pointer-generated focus must not reopen the hint.'
    },
    {
      rule: 'Use pointer events rather than CSS :hover for the timing.',
      why: 'Synthetic story pointers do not change CSS hover, and touch must not start the hover timer.'
    },
    {
      rule: 'Keep essential instructions outside the hint.',
      why: 'Touch and pens without hover cannot discover this supplementary content.'
    }
  ],
  related: [
    {
      slug: 'safe-triangle',
      relation: 'Protects travel toward a submenu; this grace period only shares tooltip timing.'
    },
    { slug: 'touch-shortcuts', relation: 'Long press is a separate touch interaction; these source hints have none.' }
  ],
  sources: [{ label: 'Paint toolbar hints', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Headless delay group used here', path: 'apps/ui-reference/features/hover-hints/createHintGroup.ts' },
    { label: 'Original timing and pen workaround', path: 'apps/paint/src/shared/ui/createHoverHints.ts' },
    { label: 'Original hint card', path: 'apps/paint/src/shared/ui/HintCard.tsx' },
    { label: 'Toolbar placement', path: 'apps/paint-lab/src/variants/studio/ToolBar.tsx' },
    { label: 'Transform hint placement', path: 'apps/paint/src/features/transform/TransformActions.tsx' }
  ],
  story: async (play) => {
    await play.moveTo('away', { durationMs: 120 });
    await play.wait(350);
    await play.moveTo('brush', { durationMs: 80 });
    await play.wait(100);
    await play.frame('Cold: the first hint is still waiting for its 400 ms dwell.');
    await play.wait(420);
    await play.frame('The first hint opens and warms the whole toolbar.');
    await play.moveTo('eraser', { durationMs: 100 });
    await play.wait(30);
    await play.frame('Slide to Eraser: the warm hint opens immediately.');
    await play.moveTo('select', { durationMs: 100 });
    await play.wait(30);
    await play.frame('Select shares the same warm group.');
    await play.moveTo('away', { durationMs: 100 });
    await play.wait(350);
    await play.moveTo('layers', { durationMs: 80 });
    await play.wait(100);
    await play.frame('After 300 ms away, Layers has to wait again.');
    await play.wait(420);
    await play.frame('The cold delay completes and Layers appears.');
    play.down();
    await play.frame('Press: the hint hides even if a pen never reports leaving.');
    play.up();
    await play.moveTo('away', { durationMs: 100 });
    await play.wait(350);
  }
});
