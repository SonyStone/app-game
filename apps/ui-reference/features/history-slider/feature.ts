import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'History scrubber',
  summary: 'Drag a notched track to undo or redo drawing steps, revealing History after the first undo.',
  aliases: [
    { name: 'History slider', where: 'Infinite Painter' },
    { name: 'Undo history scrubber', where: 'Drawing editors' },
    { name: 'Notched undo slider' },
    { name: 'Time-lapse scrub' }
  ],
  misnomers: [
    'slider that undoes the drawing',
    'drag backwards through edits',
    'little ticks for undo',
    'ползунок истории',
    'отмотать рисунок назад',
    'шкала отмены действий'
  ],
  tags: [
    'workspace',
    'canvas',
    'value-input',
    'gesture:scrub',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    { part: 'canvas', name: 'Drawing preview', role: 'Shows strokes present in the selected history state.' },
    { part: 'undo', name: 'Undo', role: 'Moves back one state and reveals the History button.' },
    { part: 'redo', name: 'Redo', role: 'Moves forward one state; disabled at the newest state.' },
    { part: 'history', name: 'History toggle', role: 'Opens or closes the bottom track after the first undo.' },
    { part: 'track', name: 'History track', role: 'Maps horizontal distance to discrete history states.' },
    { part: 'notch', name: 'State notch', role: 'One mark per state, including the empty starting canvas.' },
    { part: 'thumb', name: 'Scrub thumb', role: 'Follows requested notches and supports keyboard navigation.' },
    { part: 'position', name: 'Position readout', role: 'Shows the number of strokes currently displayed.' }
  ],
  motion: [
    {
      part: 'thumb',
      when: 'drag',
      property: 'left',
      change: 'Snaps immediately to the nearest notch, from 0% to 100%',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Measure relative steps from the last requested notch.',
      why: 'The history engine may reply after several pointer events. Subtracting its stale current value repeats undo commands.'
    },
    {
      rule: 'Include the initial state in count.',
      why: 'Six strokes have seven states. The fraction divides by count minus one, with a guard for zero or one state.'
    },
    {
      rule: 'Use the same inset in layout and hit testing.',
      why: 'An 18 px inset keeps the end thumbs inside the track and lets both end states remain reachable.'
    },
    {
      rule: 'Settle engine work before starting another scrub session.',
      why: 'Ending a session returns ownership to the authoritative current state. This extraction does not queue commands or acknowledge asynchronous work.'
    },
    {
      rule: 'Match pointer IDs and release capture on disposal.',
      why: 'Other fingers or gallery previews must not move this thumb, and an unmounted demo must not retain a pointer.'
    },
    {
      rule: 'Keep destructive clearing out of Undo long press.',
      why: 'The source deliberately omits Infinite Painter’s long-press layer clear because it is too easy to trigger.'
    }
  ],
  related: [{ slug: 'history-dial', relation: 'The circular form of relative undo/redo scrubbing.' }],
  sources: [{ label: 'Paint Infinite Painter history controls', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Headless notched scrub', path: 'apps/ui-reference/features/history-slider/createNotchedScrub.ts' },
    { label: 'Original history controls and slider', path: 'apps/paint-lab/src/variants/infinite/HistoryControls.tsx' }
  ],
  story: async (play) => {
    await play.frame('Six strokes, before the first undo.');
    await play.click('undo');
    await play.frame('Undo removes one stroke and reveals History.');
    await play.click('history');
    await play.frame('History opens a track with seven state notches.');
    await play.drag({ part: 'track', x: 0.08 }, { from: 'thumb', durationMs: 1000 });
    await play.frame('Scrub left to the empty starting canvas.');
    await play.drag({ part: 'track', x: 0.92 }, { from: 'thumb', durationMs: 1000 });
    await play.frame('Scrub right to restore all six strokes.');
    await play.moveTo('thumb');
    await play.press('ArrowLeft');
    await play.frame('Left arrow undoes exactly one notch.');
    await play.click('history');
  }
});
