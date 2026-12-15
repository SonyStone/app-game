import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Timeline scrubber',
  summary: 'Drag a playhead to inspect integer video frames, with paused scrubbing and visible buffered ranges.',
  aliases: [
    { name: 'Playhead scrubber', where: 'Video editors' },
    { name: 'Seek bar', where: 'Media players' },
    { name: 'Frame ruler', where: 'Animation tools' },
    { name: 'Video scrubber with buffered ranges', where: 'Streaming players' }
  ],
  misnomers: [
    'the line you drag through a video',
    'video progress slider with grey chunks',
    'triangle that moves along frames',
    'полоска перемотки видео',
    'ползунок текущего кадра',
    'линия с загруженными кусками'
  ],
  tags: [
    'value-input',
    'workspace',
    'gesture:scrub',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    {
      part: 'video',
      name: 'Video frame',
      role: 'A square moves and rotates with the selected frame; playback text appears on the feature page.'
    },
    { part: 'play', name: 'Playback toggle', role: 'Starts or pauses the simulated video.' },
    { part: 'track', name: 'Seek track', role: 'Maps absolute pointer position to a bounded integer frame.' },
    {
      part: 'buffer',
      name: 'Buffered ranges',
      role: 'Separate shaded segments show loaded frames without filling gaps.'
    },
    { part: 'playhead', name: 'Playhead', role: 'A thin marker with a larger 28 by 44 px hit area.' },
    { part: 'ruler', name: 'Frame ruler', role: 'Labels the beginning, midpoint and last frame.' }
  ],
  motion: [
    {
      part: 'playhead',
      when: 'seek',
      property: 'left',
      change: '0% to 100% in discrete frame steps, without interpolation',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Use clientX minus the track rect left.',
      why: 'offsetX changes its origin when the event target is a playhead or buffered segment.'
    },
    {
      rule: 'Clamp to zero through frame count minus one.',
      why: 'Dragging outside the track must not request negative or nonexistent frames.'
    },
    {
      rule: 'Ignore tracks narrower than one CSS pixel.',
      why: 'Hidden or collapsed tracks otherwise divide by zero or amplify tiny movements.'
    },
    {
      rule: 'Restore the prior playback state on release and cancellation.',
      why: 'A paused video should stay paused; an interrupted playing video should resume.'
    },
    {
      rule: 'Follow only the initiating pointerId.',
      why: 'Another finger or a neighbouring preview must not seek or finish this drag.'
    },
    {
      rule: 'Provide keyboard seeking and a slider name.',
      why: 'Dragging alone excludes keyboard and assistive technology users.'
    }
  ],
  related: [
    { slug: 'history-slider', relation: 'Scrubs discrete undo states rather than video frames and buffer ranges.' },
    {
      slug: 'scrub-number',
      relation: 'Changes a number through relative movement instead of mapping an absolute track position.'
    }
  ],
  sources: [
    {
      label: 'Film annotation player timeline',
      href: '/packages/film-annotation-player/Timeline.tsx',
      author: 'this workspace'
    },
    {
      label: 'Experimental sequence timeline',
      href: '/packages/sequence-editor/timeline.tsx',
      author: 'this workspace'
    }
  ],
  implementations: [
    { label: 'Headless extraction', path: 'apps/ui-reference/features/timeline-scrubber/createScrubber.ts' },
    { label: 'Original playhead and buffer shading', path: 'packages/film-annotation-player/Timeline.tsx' },
    { label: 'Original captured pointer stream', path: 'packages/film-annotation-player/events/pointer.ts' },
    { label: 'Related draggable value points, not extracted', path: 'packages/sequence-editor/timeline.tsx' }
  ],
  story: async (play) => {
    await play.frame('Paused video with three separate buffered ranges.');
    await play.click('play');
    await play.wait(500);
    await play.frame('Playback advances the frame and playhead.');
    await play.moveTo('playhead');
    play.down();
    await play.moveTo({ part: 'track', x: 0.72 }, { durationMs: 650 });
    await play.frame('Dragging pauses playback and seeks to frame 86.');
    play.up();
    await play.wait(300);
    await play.frame('Release resumes the previously playing video.');
    await play.click('play');
    await play.click({ part: 'track', x: 0.36 });
    await play.frame('A track press jumps to frame 43, including across buffer gaps.');
    await play.press('ArrowRight');
    await play.press('ArrowRight');
    await play.frame('Two right-arrow presses advance exactly two frames while paused.');
    await play.wait(450);
  }
});
