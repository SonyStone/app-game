import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Colour picker',
  summary: 'Choose a colour in a saturation/value square, tune linked channels, or enter an exact hex value.',
  aliases: [
    { name: 'HSV picker', where: 'Graphics editors' },
    { name: 'Saturation/value square', where: 'HSV controls' },
    { name: 'Colour popover', where: 'Inspector panels' },
    { name: 'Colour input with linked models', where: 'RGB, HSV and HSL editors' }
  ],
  misnomers: [
    'colour box with a rainbow slider',
    'square that changes the colour',
    'hex popup',
    'квадрат выбора цвета',
    'цветной ползунок',
    'окошко с кодом цвета'
  ],
  tags: [
    'value-input',
    'overlay',
    'workspace',
    'gesture:drag',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    { part: 'trigger', name: 'Colour swatch trigger', role: 'Opens the picker and previews the live colour.' },
    { part: 'popup', name: 'Colour popover', role: 'Contains one editable session inside the demo tile.' },
    {
      part: 'square',
      name: 'Saturation/value square',
      role: 'Horizontal movement changes saturation; upward movement increases value.'
    },
    { part: 'marker', name: 'SV marker', role: 'Shows the current saturation and value.' },
    { part: 'hue', name: 'Hue strip', role: 'Chooses the hue without changing saturation or value.' },
    {
      part: 'models',
      name: 'Model selector',
      role: 'Switches the linked channel controls between RGB, HSV and HSL. Shown on the feature page; hidden in previews.'
    },
    { part: 'channels', name: 'Channel controls', role: 'Gradient tracks and numeric fields edit the selected model.' },
    {
      part: 'original',
      name: 'Opening swatch',
      role: 'Restores the starting colour as a live edit. Shown on the feature page; hidden in previews.'
    },
    { part: 'hex', name: 'Hex field', role: 'Accepts #rgb or #rrggbb; invalid text restores the current colour.' },
    { part: 'apply', name: 'Apply button', role: 'Commits the entire popup session once.' },
    {
      part: 'saved',
      name: 'Committed colour',
      role: 'Remains unchanged until the popup commits. Shown on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'marker',
      when: 'drag or arrow key',
      property: 'left, top',
      change: 'Tracks saturation and inverted value immediately',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep hue when a conversion produces grey or black.',
      why: 'Those RGB colours carry no hue; overwriting the remembered hue makes the strip jump to red.'
    },
    {
      rule: 'Keep live edits separate from commits.',
      why: 'A caller can record one undo step for the session; Escape restores the original HSV snapshot.'
    },
    {
      rule: 'Match the captured pointer ID and release capture on disposal.',
      why: 'Other fingers and neighbouring previews must not steer an active track.'
    },
    {
      rule: 'Make the square keyboard operable.',
      why: 'The source square has no direct keyboard handling. This extraction adds arrows for S/V and Shift acceleration.'
    },
    {
      rule: 'Preserve theme variables when escaping clipping.',
      why: 'The source portals into the themed app root rather than an unthemed body. This tile intentionally contains its popup.'
    }
  ],
  related: [
    { slug: 'color-wheel', relation: 'A circular hue arrangement with a gamut mask instead of an HSV square.' },
    {
      slug: 'eyedropper-loupe',
      relation: 'Samples existing pixels; this picker constructs a colour from linked models.'
    }
  ],
  sources: [{ label: 'SVG editor colour popup', href: '/solid-svg-editor', author: 'this workspace' }],
  implementations: [
    {
      label: 'Original popup, square and gradient tracks',
      path: 'apps/solid-svg-editor/src/features/color-picker/ColorPopup.tsx'
    },
    { label: 'Original colour conversions', path: 'apps/solid-svg-editor/src/editor/colors.ts' },
    { label: 'Linked colour model and session', path: 'apps/ui-reference/features/color-picker/createColorModel.ts' },
    { label: 'Pointer and keyboard tracks', path: 'apps/ui-reference/features/color-picker/createTrack.ts' },
    { label: 'Copyable conversions', path: 'apps/ui-reference/features/color-picker/conversions.ts' }
  ],
  story: async (play) => {
    await play.frame('A swatch opens a colour editing session.');
    await play.click('trigger');
    await play.wait(250);
    await play.frame('The popup stays inside its tile, with linked fields and the opening swatch.');
    await play.drag(
      { part: 'square', x: 0.85, y: 0.2 },
      { from: { part: 'square', x: 0.25, y: 0.7 }, durationMs: 900 }
    );
    await play.frame(
      'Drag right and up to increase saturation and value. The linked channel values follow the square.'
    );
    await play.drag({ part: 'hue', x: 0.7 }, { from: { part: 'hue', x: 0.2 }, durationMs: 900 });
    await play.frame('The hue strip changes the colour while preserving the square position.');
    await play.click('apply');
    await play.frame('Apply closes and commits the session once.');
    await play.wait(400);
  }
});
