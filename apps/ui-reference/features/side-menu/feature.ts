import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Reveal side menu',
  summary:
    'The page steps back into a dimmed card and slides aside, uncovering a menu that lay underneath it; a press on the card brings the page back.',
  aliases: [
    { name: 'Side menu' },
    { name: 'Push menu' },
    { name: 'Off-canvas menu', where: 'web' },
    { name: 'Scale-down reveal', where: 'codrops' },
    { name: 'Navigation drawer', where: 'Material, but there the drawer covers the page' }
  ],
  misnomers: [
    'menu that pushes the page aside',
    'the screen shrinks and a menu shows behind it',
    'page becomes a card and moves away',
    'штука сбоку выезжает и экран уменьшается',
    'экран отъезжает в карточку, а за ним меню',
    'меню под страницей'
  ],
  tags: [
    'navigation',
    'menu',
    'motion:scale-down',
    'motion:stagger',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    {
      part: 'card',
      name: 'Card',
      role: 'The page itself, scaled down with a margin above and below, with rounded corners. It keeps its layout width and moves only by transform, so nothing inside reflows.',
      phrase: 'the screen that shrinks and moves away'
    },
    {
      part: 'shade',
      name: 'Shade',
      role: 'A dark veil over the card while the menu is open, so the menu reads as the active layer.',
      phrase: 'the page goes darker'
    },
    {
      part: 'panel',
      name: 'Panel',
      role: 'The menu, at the edge under the card. It is there all along; the card uncovers it.',
      phrase: 'the menu behind the page'
    },
    {
      part: 'caption',
      name: 'Group caption',
      role: 'A small heading over each group of entries, with a hairline above the group.'
    },
    {
      part: 'entry',
      name: 'Entry',
      role: 'One menu item. Choosing it runs it and closes the menu.'
    },
    {
      part: 'trigger',
      name: 'Trigger',
      role: 'An icon button in the corner on the panel’s side. Its plus turns into a cross when open.',
      phrase: 'the menu button that turns into a cross'
    },
    {
      part: 'back',
      name: 'Back',
      role: 'A transparent button over the stepped-back card: a press anywhere on the card closes the menu.',
      phrase: 'tap the page to go back'
    }
  ],
  motion: [
    {
      part: 'card',
      when: 'open and close',
      property: 'transform: translate, scale; width; border-radius',
      change: 'full screen → scaled to leave a margin above and below, its near edge drawn back by the panel’s width',
      durationMs: 520,
      easing: 'easeOutQuint'
    },
    {
      part: 'shade',
      when: 'open and close',
      property: 'opacity',
      change: '0 → 0.22 black',
      durationMs: 520,
      easing: 'ease'
    },
    {
      part: 'panel',
      when: 'open and close',
      property: 'transform: translateX',
      change: 'drifts in by 12% of its width while it is uncovered',
      durationMs: 520,
      easing: 'easeOutQuint'
    },
    {
      part: 'entry',
      when: 'open',
      property: 'opacity; transform: translateY',
      change: 'fade in (300 ms, ease) while rising 6 px (420 ms), one after another',
      durationMs: 420,
      delayMs: 140,
      staggerMs: 35,
      easing: 'easeOutQuint'
    },
    {
      part: 'entry',
      when: 'close',
      property: 'opacity; transform: translateY',
      change: 'all drop 6 px and fade together, no stagger',
      durationMs: 160,
      easing: 'ease'
    },
    {
      part: 'trigger',
      when: 'open and close',
      property: 'padding; plus transform: rotate',
      change: 'the plus turns 45° into a cross',
      durationMs: 300,
      easing: 'easeOutQuint'
    }
  ],
  pitfalls: [
    {
      rule: 'Animate only transform and width.',
      why: 'Rebuilding the page at a new size each frame stutters on tablets and resets canvases and scroll positions.'
    },
    {
      rule: 'Make the page inert while the menu is open.',
      why: 'Otherwise a press on the card reaches the page beneath the back button, and Tab walks into the hidden page.'
    },
    {
      rule: 'Move focus into the panel on open, and back to the trigger on close only if it was inside the panel.',
      why: 'Otherwise a closing menu steals focus from what the user just clicked.'
    },
    {
      rule: 'On narrow screens let the panel cover the card.',
      why: 'When the card would be too small beside the panel it stops being readable; the demo switches to covering (`covers`) in small tiles.'
    },
    {
      rule: 'Stagger entries only on the way in.',
      why: 'Staggered entries on the way out delay a close for nothing.'
    },
    {
      rule: 'Keep hover extra.',
      why: 'Paint dims the neighbours of the hovered entry; nothing may depend on it, since a pen without hover and touch never see it.'
    }
  ],
  related: [
    {
      slug: 'docking',
      relation: 'Docked panels sit beside the content for good; the reveal menu is there only while open.'
    },
    { slug: 'card-stack', relation: 'Also a page turning into a card, but one of many in a deck.' }
  ],
  sources: [{ label: 'Paint: Puck UI side menu', href: '/paint/components', author: 'this workspace' }],
  implementations: [
    { label: 'Paint SideMenu with the three-finger edge pull', path: 'apps/paint-lab/src/features/side-menu/SideMenu.tsx' },
    { label: 'Edge pull gesture', path: 'apps/paint-lab/src/features/side-menu/createEdgePull.ts' }
  ],
  story: async (play) => {
    await play.frame('Closed: the page fills the screen; a plus button waits in the corner.');
    await play.click('trigger');
    await play.wait(80);
    await play.frame('The page starts to shrink and draw back; the plus starts turning into a cross.');
    await play.wait(120);
    await play.frame('Half way: the card has its margins; the menu is uncovered.');
    await play.wait(150);
    await play.frame('Entries rise one after another.');
    await play.wait(500);
    await play.frame('Open. The plus became a close button.');
    await play.moveTo({ part: 'entry', nth: 4, x: 0.3 });
    await play.wait(500);
    await play.moveTo({ part: 'back', x: 0.45, y: 0.55 });
    await play.click();
    await play.wait(700);
    await play.frame('A press on the card, Escape or the close button brings the page back.');
  }
});
