import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Shared element transition',
  summary: 'A folder tile grows into its detail panel, then shrinks back to the tile that opened it.',
  aliases: [
    { name: 'Hero transition', where: 'Flutter' },
    { name: 'View transition', where: 'View Transitions API' },
    { name: 'Container transform', where: 'Material motion' },
    { name: 'Matched geometry effect', where: 'SwiftUI' },
    { name: 'Folder zoom', where: 'tile launchers' }
  ],
  misnomers: [
    'the tile becomes the page',
    'card grows into a panel',
    'zoom into a folder',
    'animate back into the same tile',
    'плитка раскрывается в папку',
    'карточка превращается в страницу',
    'папка сворачивается обратно'
  ],
  tags: [
    'navigation',
    'container',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:flip',
    'motion:morph',
    'motion:fade'
  ],
  parts: [
    { part: 'grid', name: 'Tile grid', role: 'The surrounding view crossfades out while a folder opens.' },
    {
      part: 'tile',
      name: 'Source tile',
      role: 'The visible folder and the measured starting rectangle; closing returns here.',
      phrase: 'the little square that opens'
    },
    {
      part: 'panel',
      name: 'Destination panel',
      role: 'A larger container translated, uniformly scaled and clipped from the tile rectangle.',
      phrase: 'the folder after it opens'
    },
    { part: 'content', name: 'Panel contents', role: 'New details crossfade in while the container grows.' },
    { part: 'close', name: 'Close control', role: 'Closes the panel and returns focus to the source tile.' }
  ],
  motion: [
    {
      part: 'panel',
      when: 'open and close',
      property: 'transform: translate, scale; clip-path',
      change: 'measured tile rectangle ↔ measured panel rectangle, clipped from the bottom',
      durationMs: 480,
      easing: { name: 'Folder morph', value: 'cubic-bezier(0.2, 0.9, 0.1, 1)' }
    },
    { part: 'grid', when: 'open and close', property: 'opacity', change: '1 ↔ 0', durationMs: 300, easing: 'linear' },
    { part: 'content', when: 'open and close', property: 'opacity', change: '0 ↔ 1', durationMs: 300, easing: 'linear' }
  ],
  pitfalls: [
    {
      rule: 'Keep gallery morphs local.',
      why: 'document.startViewTransition holds rendering across the entire document and a new call skips a running transition. Independent previews would interfere.'
    },
    {
      rule: 'Poll route targets with timers and a deadline.',
      why: 'requestAnimationFrame cannot progress while a view transition holds rendering. The app polls every 16 ms and gives up after 1.5 s.'
    },
    {
      rule: 'Pair one visible source with one destination.',
      why: 'Duplicate view-transition-name values cannot form a pair. When another folder opens, use its visible tile, even when a different panel is open.'
    },
    {
      rule: 'Clip and top-align snapshots; finish competing entrances.',
      why: 'Different aspect ratios otherwise stretch content, and a remounted tile entrance changes the geometry the morph lands on.'
    },
    {
      rule: 'Handle history traversal before the router.',
      why: 'Back needs a source snapshot before the old panel disappears; the source listens to popstate in capture and replays it inside the transition.'
    },
    {
      rule: 'Respect reduced motion and missing APIs.',
      why: 'Navigation must still work without animation. The local demo switches immediately when reduced motion is enabled or Web Animations is absent.'
    }
  ],
  related: [
    {
      slug: 'card-stack',
      relation: 'Keeps several pages as a stack rather than pairing a tile with a replacement view.'
    },
    { slug: 'bottom-sheet', relation: 'Slides a separate panel over content rather than transforming its source.' }
  ],
  sources: [{ label: 'App router folder transitions and the home page', href: '/', author: 'this workspace' }],
  implementations: [
    {
      label: 'Route snapshots, target wait and Back handling',
      path: 'packages/app-router/components/folder-transition.ts'
    },
    {
      label: 'Snapshot timing, clipping and alignment',
      path: 'packages/app-router/components/folder-transition.module.css'
    },
    { label: 'Inline folder panel', path: 'packages/app-router/components/inline-folder.tsx' },
    { label: 'Home page folder navigation and history depth', path: 'apps/web/src/home/home-page.tsx' }
  ],
  story: async (play) => {
    await play.frame('Four folder tiles wait in the grid.');
    await play.click({ part: 'tile', nth: 0 });
    await play.wait(80);
    await play.frame('The selected tile grows; the grid fades behind it.');
    await play.wait(500);
    await play.frame('The folder panel fills the view with its new contents.');
    await play.click('close');
    await play.wait(80);
    await play.frame('Close reverses the morph toward the original tile.');
    await play.wait(500);
    await play.frame('The same grid returns, with focus on the source tile.');
    play.use('touch');
    await play.click({ part: 'tile', nth: 3 });
    await play.wait(550);
    await play.frame('A touch opens Archive from its own tile in the opposite corner.');
    await play.click('close');
    await play.wait(550);
  }
});
