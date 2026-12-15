import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Awareness HUD',
  summary:
    'Eyes above watchers, a strongest-suspicion bar and a red screen rim show when a hidden player is being noticed.',
  aliases: [
    { name: 'Detection meter', where: 'Stealth games' },
    { name: 'Stealth indicator' },
    { name: 'Suspicion meter' },
    { name: 'Spotted vignette' },
    { name: 'World-anchored status icon' }
  ],
  misnomers: [
    'red edges when enemies see me',
    'eye filling above an enemy',
    'how close the guard is to spotting you',
    'красная рамка когда заметили',
    'глаз над охранником',
    'полоска подозрения'
  ],
  tags: [
    'canvas',
    'hud',
    'overlay',
    'gesture:drag',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:fade'
  ],
  parts: [
    {
      part: 'scene',
      name: 'World view',
      role: 'A light TypeGPU ground grid with two warm-coloured watcher tokens and plain obstacles.'
    },
    {
      part: 'player',
      name: 'Player token',
      role: 'Drag the blue disc or use arrow keys to enter and leave view cones.'
    },
    { part: 'cone', name: 'View cone', role: 'Shows each watcher’s direction and detection range.' },
    {
      part: 'eye',
      name: 'Watcher eye',
      role: 'Hidden at or below 0.02 suspicion; its pupil becomes opaque as suspicion rises and turns red on detection.'
    },
    {
      part: 'suspicion-bar',
      name: 'Maximum suspicion',
      role: 'Shows the strongest watcher, never the sum of all watchers.'
    },
    { part: 'status', name: 'Detection status', role: 'Labels the state Hidden, Suspected or Spotted.' },
    { part: 'rim', name: 'Spotted rim', role: 'A viewport-wide, hit-transparent red inset shadow.' },
    { part: 'camera', name: 'Camera pan', role: 'Moves the camera while the eyes stay above their watchers.' }
  ],
  motion: [
    {
      part: 'rim',
      when: 'a watcher starts or stops seeing the player',
      property: 'opacity',
      change: '0 ↔ 1',
      durationMs: 150,
      easing: 'linear'
    },
    {
      part: 'eye',
      when: 'suspicion changes or camera pans',
      property: 'pupil opacity; left, top',
      change: '0.35 + 0.65 × suspicion; projected CSS pixels',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'suspicion-bar',
      when: 'suspicion changes',
      property: 'width',
      change: '0–100% of maximum suspicion',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Cover the entire viewport and disable pointer hits on the rim.',
      why: 'A warning inside a small panel misses the screen edge; a hit-taking overlay interrupts play.'
    },
    {
      rule: 'Project world anchors again whenever camera or viewport changes.',
      why: 'Cached screen coordinates make eyes slide away from watchers. Apply icon offsets after projection in CSS pixels.'
    },
    {
      rule: 'Use an authoritative sees flag for the rim and red eye.',
      why: 'Suspicion and visibility are separate inputs. A watcher may see the player even with a low meter value.'
    },
    {
      rule: 'Aggregate suspicion with a maximum.',
      why: 'Adding watchers would imply detection even when none is close to noticing the player.'
    },
    {
      rule: 'Match the active pointer and dispose animation frames and listeners.',
      why: 'Another finger or gallery preview must not move the player; unmounted scenes must stop updating.'
    }
  ],
  related: [
    {
      slug: 'offscreen-marker',
      relation:
        'Indicates a world target outside the view; awareness eyes follow visible watchers without edge clamping.'
    }
  ],
  sources: [{ label: 'Tanki spy HUD', href: '/tanki', author: 'this workspace' }],
  implementations: [
    {
      label: 'Headless awareness and projection helpers',
      path: 'apps/ui-reference/features/awareness-hud/createAwarenessHud.ts'
    }
  ],
  story: async (play) => {
    await play.frame('Hidden: the blue token is outside both warm-coloured watchers’ view cones.');
    await play.moveTo('player');
    play.down();
    await play.moveTo({ part: 'scene', x: 0.52, y: 0.43 }, { durationMs: 650 });
    await play.wait(450);
    await play.frame('Inside the first cone: its eye gains opacity and the strongest-suspicion bar rises.');
    await play.wait(1300);
    play.up();
    await play.frame('Spotted: the eye turns red and the viewport rim fades in over 150 ms.');
    await play.click('camera');
    await play.frame('Camera panned: the eye remains positioned above its watcher in screen pixels.');
    play.use('touch');
    await play.drag({ part: 'scene', x: 0.15, y: 0.82 }, { from: 'player', durationMs: 650 });
    await play.wait(250);
    await play.frame('Outside both cones: detection stops, the rim clears and suspicion decays.');
    await play.wait(1900);
    await play.frame('Hidden again: the bar empties and watcher eyes disappear.');
  }
});
