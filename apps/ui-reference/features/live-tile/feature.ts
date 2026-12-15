import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Live tile',
  summary: 'A grid of square-edged launch tiles that tilt under a press and cycle previews at independent intervals.',
  aliases: [
    { name: 'Live tiles', where: 'Windows Phone and Windows 8 Start' },
    { name: 'Metro tile', where: 'Microsoft Metro' },
    { name: 'Press tilt' },
    { name: 'Start screen tile' },
    { name: 'Widget tile' }
  ],
  misnomers: [
    'squares that tip when pressed',
    'Windows phone moving boxes',
    'dashboard cards with rotating pictures',
    'плитки как в Windows',
    'квадраты наклоняются при нажатии',
    'живые плитки с картинками'
  ],
  tags: [
    'navigation',
    'layout',
    'container',
    'grid-snap',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:scale-down',
    'motion:slide'
  ],
  parts: [
    { part: 'grid', name: 'Tile grid', role: 'Four cells across with gutters one seventh of a cell.' },
    { part: 'corner-tile', name: 'Small tile', role: 'A 1×1 launch target; press near an edge to tilt it.' },
    { part: 'wide-tile', name: 'Wide tile', role: 'A 2×1 footprint on the same cell grid.' },
    { part: 'live-tile', name: 'Live tile', role: 'A 2×2 target whose previews slide upward every 5–9 seconds.' },
    { part: 'slides', name: 'Preview stack', role: 'The incoming and outgoing wireframe images.' },
    { part: 'folder-tile', name: 'Folder tile', role: 'A 2×2 target representing several pages.' },
    { part: 'folder-face', name: 'Miniature grid', role: 'Four miniature pages arranged 2×2.' },
    { part: 'label', name: 'Tile label', role: 'A persistent placeholder bar, frosted over the folder previews.' },
    {
      part: 'count',
      name: 'Page count',
      role: 'A placeholder for the page count; the folder button names the four pages accessibly.'
    }
  ],
  motion: [
    {
      part: 'corner-tile',
      when: 'press',
      property: 'transform',
      change: 'Rotate by centred press fraction × 14° and scale to 0.96; centre presses only scale.',
      durationMs: 90,
      easing: { name: 'Tile ease out', value: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    },
    {
      part: 'corner-tile',
      when: 'release, cancel or leave',
      property: 'transform',
      change: 'Return to zero rotation and scale 1.',
      durationMs: 260,
      easing: { name: 'Tile ease out', value: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    },
    {
      part: 'slides',
      when: 'independent 5000–9000 ms timer',
      property: 'transform',
      change: 'Incoming preview 100% → 0; previous preview 0 → −100%.',
      durationMs: 900,
      easing: { name: 'Preview ease out', value: 'cubic-bezier(0.1, 0.9, 0.2, 1)' }
    }
  ],
  pitfalls: [
    {
      rule: 'Measure the press as a fraction of the tile.',
      why: 'Pixel offsets give different tilt strengths to small and large tiles. The source uses a 14° multiplier, yielding ±7° at the edges.'
    },
    {
      rule: 'Choose each tile’s period once.',
      why: 'A shared timer makes neighbours switch in unison; resampling every render makes the pace unstable. Random periods reduce synchrony but do not guarantee distinct values.'
    },
    {
      rule: 'Release on up, cancel, leave and blur.',
      why: 'Touch cancellation and keyboard focus changes otherwise leave a tile looking pressed. Ignore other pointer ids.'
    },
    {
      rule: 'Stop the timer for reduced motion and fewer than two slides.',
      why: 'A static image needs no work, and a zero slide count must never enter modulo arithmetic.'
    },
    {
      rule: 'Keep the tile’s layout footprint fixed.',
      why: 'Transform feedback must not repack the surrounding grid or move the pointer target.'
    }
  ],
  related: [
    {
      slug: 'shared-element',
      relation:
        'A folder tile can open by morphing into its destination; this entry covers its closed face and press feedback.'
    },
    { slug: 'lego-board', relation: 'Adds rearrangement and resizing to a cell-based widget grid.' }
  ],
  sources: [{ label: 'Home tile grid', href: '/', author: 'this workspace' }],
  implementations: [
    { label: 'Home page tile groups and folders', path: 'apps/web/src/home/home-page.tsx' },
    { label: 'Press tilt extraction', path: 'apps/ui-reference/features/live-tile/createPressTilt.ts' },
    { label: 'Slideshow extraction', path: 'apps/ui-reference/features/live-tile/createSlideshow.ts' },
    { label: 'Original Tile, Folder and slideshow', path: 'packages/app-router/components/tile-grid.tsx' },
    { label: 'Original grid and motion styles', path: 'packages/app-router/components/tile-grid.module.css' }
  ],
  story: async (play) => {
    await play.frame('Small, wide, live and folder tiles share one cell grid.');
    await play.moveTo({ part: 'corner-tile', x: 0.12, y: 0.12 });
    play.down();
    await play.wait(160);
    await play.frame('A corner press tilts the tile toward the pressed corner.');
    play.up();
    await play.wait(320);
    await play.moveTo({ part: 'live-tile', x: 0.5, y: 0.5 });
    play.down();
    await play.wait(160);
    await play.frame('A centre press sinks the tile without rotation.');
    play.up();
    await play.moveTo('folder-tile');
    await play.frame('The folder face shows four miniature pages under frosted label and count placeholders.');
    await play.wait(9200);
    await play.frame('The live preview has advanced on its own 5–9 second clock.');
  }
});
