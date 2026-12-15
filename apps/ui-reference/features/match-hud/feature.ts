import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Match HUD',
  summary:
    'Team clocks, member pips, an objective dial and a bounded feed explain a live match without covering the playfield.',
  aliases: [
    { name: 'Scoreboard HUD', where: 'Multiplayer games' },
    { name: 'Kill feed' },
    { name: 'Objective dial' },
    { name: 'Team clocks' },
    { name: 'Respawn timer' }
  ],
  misnomers: [
    'the timers above the game',
    'little squares showing who is dead',
    'circle that counts people on the point',
    'таймеры команд над игрой',
    'квадратики живых игроков',
    'круг захвата точки'
  ],
  tags: ['hud', 'overlay', 'input:mouse', 'input:touch', 'input:pen', 'input:keyboard'],
  parts: [
    {
      part: 'clock',
      name: 'Team clocks',
      role: 'Flank the objective. Ownership fills the clock with the team colour.'
    },
    {
      part: 'pip',
      name: 'Member pips',
      role: 'Stable member slots invert on death and count down to respawn. A neutral outline marks you.'
    },
    {
      part: 'dial',
      name: 'Objective dial',
      role: 'Capture progress fills the ring; one centre reading follows lock, contested, occupants, empty priority.'
    },
    { part: 'feed', name: 'Kill feed', role: 'Oldest first, newest at the bottom; names retain team colours.' },
    { part: 'player', name: 'Player status', role: 'Replaces the living player panel with a respawn countdown.' },
    {
      part: 'weapon',
      name: 'Charge row',
      role: 'A charge weapon exposes charge progress; steady-cadence weapons need no row.'
    },
    {
      part: 'pause',
      name: 'Pause control',
      role: 'Freezes the scripted match and opens settings; Resume closes them.'
    },
    {
      part: 'notch',
      name: 'Default notch',
      role: 'Marks the default on the same normalized range as the slider fill.'
    },
    { part: 'value', name: 'Changed value', role: 'Bold, underlined text identifies a value away from its default.' },
    { part: 'result', name: 'Result sheet', role: 'Replaces live status when the match finishes.' }
  ],
  motion: [
    {
      part: 'dial',
      when: 'capture advances',
      property: 'stroke-dasharray',
      change: '0 to 100 percent of the ring',
      durationMs: 100,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Choose one centre reading.',
      why: 'A lock countdown, contest mark and occupant count overlap unless priority is explicit. No occupants is a fourth, empty reading.'
    },
    {
      rule: 'Keep dead members in their slots.',
      why: 'Removing a pip makes the roster jump and loses the own-player marker.'
    },
    {
      rule: 'Use the same min and max for notch and fill.',
      why: 'Dividing the default by max alone puts it at the wrong position when min is nonzero.'
    },
    {
      rule: 'Bound the feed without reversing it.',
      why: 'An unbounded feed covers the field; reversing changes the location where players expect new entries.'
    },
    {
      rule: 'Keep simulation timing out of the widgets.',
      why: 'Production widgets read authoritative match state. The timer here is only a demo driver and is cleared on disposal.'
    }
  ],
  related: [
    { slug: 'awareness-hud', relation: 'Shows local player awareness rather than the whole match.' },
    { slug: 'aim-reticle', relation: 'Puts weapon feedback at the aim point rather than in a match summary.' }
  ],
  sources: [{ label: 'Tanki control-point HUD', href: '/tanki', author: 'this workspace' }],
  implementations: [
    { label: 'Headless HUD readings', path: 'apps/ui-reference/features/match-hud/createMatchHud.ts' },
  ],
  story: async (play) => {
    await play.frame('Locked: the centre counts down before capture opens');
    await play.wait(3000);
    await play.frame('Capturing: the ring fills and two members occupy the point');
    await play.wait(3000);
    await play.frame('Death: your outlined pip inverts, and a kill appears at the bottom');
    await play.wait(5000);
    await play.frame('Respawn: your pip fills again; contested replaces the occupant count');
    await play.wait(5000);
    await play.frame('Ownership: Team A fills its clock; the second kill is newest at the bottom');
    await play.click('pause');
    await play.frame('Paused: the changed value and default notch share one slider range');
    await play.click('pause');
    await play.wait(8500);
    await play.frame('Finished: the result sheet replaces live match status');
  }
});
