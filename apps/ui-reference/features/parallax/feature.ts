import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Parallax layers',
  summary: 'Planes at different depths slide by different amounts as the pointer moves or the device tilts.',
  aliases: [
    { name: 'Mouse parallax', where: 'Pointer-driven illustrations' },
    { name: 'Tilt parallax', where: 'Device orientation effects' },
    { name: 'Depth layers' },
    { name: 'parallax.js scene', where: 'parallax.js' },
    { name: 'Gyroscope parallax' }
  ],
  misnomers: [
    'cards follow the mouse at different speeds',
    'floating layers that lean when I move the phone',
    '3D picture moves with cursor',
    'слои двигаются за мышкой',
    'картинка наклоняется от телефона',
    'эффект глубины при движении курсора'
  ],
  tags: ['layout', 'motion:slide', 'input:mouse', 'input:touch', 'input:pen', 'input:pen-hover'],
  parts: [
    { part: 'scene', name: 'Scene frame', role: 'Normalizes pointer position around its centre and clips the planes.' },
    { part: 'plane', name: 'Depth plane', role: 'Multiplies the shared offset by depth 0.2, 0.5 or 1.0.' },
    { part: 'hint', name: 'Input hint', role: 'Explains pointer input or the reduced-motion fallback.' },
    {
      part: 'gyro',
      name: 'Tilt toggle',
      role: 'Requests device orientation permission on demand; pointer input is the fallback.'
    }
  ],
  motion: [
    {
      part: 'plane',
      when: 'pointer move, device tilt, or return to centre',
      property: 'transform: translate3d',
      change: '10% of frame size, capped at 48px, multiplied by depth; inverted on both axes',
      durationMs: 0,
      easing: { name: 'Frame-based friction', value: '10% of remaining distance per animation frame' }
    }
  ],
  pitfalls: [
    {
      rule: 'Share input and a single frame loop.',
      why: 'Every layer must see the same sample; only its depth multiplier differs.'
    },
    {
      rule: 'Zero both gyro axes before using them.',
      why: 'A phone picked up at an angle must not begin leaning. A change beyond 30 degrees establishes a new baseline.'
    },
    {
      rule: 'Pause when no layer is visible.',
      why: 'Offscreen decoration should release its listeners and stop requesting frames.'
    },
    {
      rule: 'Respect reduced motion.',
      why: 'Continuous pointer and gyro movement can cause discomfort. Keep the planes static and disable tilt.'
    },
    {
      rule: 'Keep content independent of the effect.',
      why: 'Depth conveys decoration, not information or a hidden command. Touch should still scroll the page.'
    },
    {
      rule: 'Treat friction as a per-frame fraction.',
      why: '0.1 closes a tenth of the gap each frame, so settling time depends on refresh rate.'
    }
  ],
  related: [
    {
      slug: 'pan-zoom',
      relation: 'Changes the view of content deliberately; parallax adds decorative relative displacement.'
    },
    {
      slug: 'shared-element',
      relation: 'Connects two layouts with a transition; parallax keeps depth planes moving within one scene.'
    }
  ],
  sources: [
    {
      label: 'Shared parallax provider and motion controller',
      href: '/packages/visual-effects/src/parallax.tsx',
      author: 'this workspace'
    }
  ],
  implementations: [
    { label: 'Copyable motion controller', path: 'apps/ui-reference/features/parallax/createParallaxMotion.ts' },
    { label: 'Solid scene binding', path: 'apps/ui-reference/features/parallax/createParallaxScene.ts' },
    { label: 'Original provider and depth layers', path: 'packages/visual-effects/src/parallax.tsx' },
    { label: 'Original calibration and friction', path: 'packages/visual-effects/src/parallax-motion.ts' }
  ],
  story: async (play) => {
    play.use('mouse');
    await play.moveTo('scene');
    await play.wait(550);
    await play.frame('At the centre, all three depth planes rest on their starting positions.');
    await play.moveTo({ part: 'scene', x: 0.88, y: 0.2 }, { durationMs: 850 });
    await play.wait(450);
    await play.frame('Move to the upper right: the near plane slides farther down and left.');
    await play.moveTo({ part: 'scene', x: 0.15, y: 0.8 }, { durationMs: 1000 });
    await play.wait(450);
    await play.frame('Cross to the lower left: every plane reverses, keeping the same depth ratio.');
    await play.moveTo({ part: 'scene', x: 0.85, y: 0.8 }, { durationMs: 850 });
    await play.wait(450);
    await play.frame('Move horizontally: vertical displacement stays steady while the planes slide left.');
    await play.moveTo({ part: 'root', x: 0.99, y: 0.99 });
    await play.wait(650);
    await play.frame('Leave the frame: hover-only input eases all planes back to centre.');
  }
});
