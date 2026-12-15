import { createSignal, For, onCleanup, Show } from 'solid-js';
import { dialReading, pipState, rangePosition, trimFeed } from './createMatchHud';
import styles from './Demo.module.css';

/** Scripted match over an empty field; pause freezes the simulation and exposes a default notch. */
export default function MatchHudDemo() {
  const [elapsed, setElapsed] = createSignal(0);
  const [paused, setPaused] = createSignal(false);
  const [pace, setPace] = createSignal(1.5);
  const timer = setInterval(() => {
    if (!paused()) {
      setElapsed((time) => Math.min(24, time + 0.1));
    }
  }, 100);
  onCleanup(() => clearInterval(timer));

  const dead = () => elapsed() >= 5 && elapsed() < 10;
  const owns = () => elapsed() >= 15;
  const progress = () => rangePosition(elapsed(), 2, 15);
  const reading = () =>
    dialReading({
      locked: Math.max(0, 2 - elapsed()),
      contested: elapsed() >= 10 && !owns(),
      occupants: elapsed() >= 2 ? 2 : 0
    });
  const feed = () =>
    trimFeed(
      [
        ...(elapsed() >= 5 ? [{ id: 1, killer: 'B2', victim: 'You', team: 'blue', other: 'red' }] : []),
        ...(elapsed() >= 15 ? [{ id: 2, killer: 'A2', victim: 'B2', team: 'red', other: 'blue' }] : [])
      ],
      2
    );

  return (
    <div class={styles.root}>
      <Show
        when={elapsed() < 24}
        fallback={
          <section class={styles.result} data-part="result" aria-label="Match result">
            <strong class={styles.red}>Team A wins</strong>
            <span>Point held · 0:06</span>
            <button data-hint onClick={() => setElapsed(0)}>
              Play again
            </button>
          </section>
        }
      >
        <div class={styles.scoreboard}>
          <For each={['red', 'blue'] as const}>
            {(team) => (
              <section
                class={[styles.team, styles[team]]}
                style={{ order: team === 'red' ? 0 : 2 }}
                aria-label={`Team ${team === 'red' ? 'A' : 'B'}`}
              >
                <div data-part="clock" class={[styles.clock, { [styles.owned]: team === 'red' && owns() }]}>
                  {team === 'red' && owns()
                    ? `0:${String(Math.max(0, 10 - Math.floor(elapsed() - 15))).padStart(2, '0')}`
                    : '0:10'}
                </div>
                <div class={styles.pips}>
                  <For each={[0, 1, 2]}>
                    {(index) => {
                      const pip = () =>
                        pipState({
                          alive: !(team === 'red' && index === 0 && dead()),
                          respawnIn: 10 - elapsed(),
                          own: team === 'red' && index === 0,
                          label: String(index + 1)
                        });
                      return (
                        <span
                          data-part="pip"
                          class={[styles.pip, { [styles.inverted]: pip().inverted, [styles.own]: pip().marked }]}
                          aria-label={`${pip().marked ? 'You' : `Member ${index + 1}`}, ${pip().inverted ? `respawn in ${pip().text} seconds` : 'alive'}`}
                        >
                          {pip().text}
                        </span>
                      );
                    }}
                  </For>
                </div>
                <small>TEAM {team === 'red' ? 'A' : 'B'}</small>
              </section>
            )}
          </For>
          <div
            class={styles.objective}
            data-part="dial"
            style={{ order: 1 }}
            aria-label={`${reading().label}, ${Math.round(progress() * 100)} percent captured`}
          >
            <svg viewBox="0 0 64 64" aria-hidden="true">
              <circle class={styles.track} cx="32" cy="32" r="26" />
              <circle
                class={styles.ring}
                cx="32"
                cy="32"
                r="26"
                pathLength="100"
                stroke-dasharray={`${progress() * 100} 100`}
              />
              <text x="32" y="38" text-anchor="middle">
                {reading().text}
              </text>
            </svg>
            <small>{owns() ? 'A owns point' : reading().label}</small>
          </div>
        </div>
        <ol class={styles.feed} data-part="feed" aria-label="Kill feed">
          <For each={feed()}>
            {(entry) => (
              <li>
                <span class={styles[entry.team === 'red' ? 'red' : 'blue']}>{entry.killer}</span> eliminated{' '}
                <span class={styles[entry.other === 'red' ? 'red' : 'blue']}>{entry.victim}</span>
              </li>
            )}
          </For>
        </ol>
        <div class={styles.player} data-part="player">
          <Show when={!dead()} fallback={<span>Respawn in {Math.ceil(10 - elapsed())}s</span>}>
            <span>You · Charge weapon</span>
            <div data-part="weapon" class={styles.weapon}>
              <span style={{ width: `${rangePosition(elapsed(), 0, 3) * 100}%` }} />
            </div>
          </Show>
        </div>
      </Show>
      <footer class={styles.footer}>
        <span data-hint>{elapsed() >= 24 ? 'Match complete' : paused() ? 'Simulation paused' : 'Scripted match'}</span>
        <button
          aria-label={paused() ? 'Resume' : 'Pause'}
          data-part="pause"
          aria-expanded={paused() ? 'true' : 'false'}
          onClick={() => setPaused(!paused())}
        >
          {paused() ? '▶' : 'Ⅱ'}
        </button>
      </footer>
      <Show when={paused()}>
        <section class={styles.pause} data-part="pause-panel" aria-label="Pause settings">
          <strong aria-label="Match paused">Ⅱ</strong>
          <label class={styles.sliderLabel}>
            <span data-hint>View scale</span>
            <output data-part="value" class={{ [styles.changed]: Math.abs(pace() - 1) > 0.000001 }}>
              {pace().toFixed(1)}×
            </output>
            <span
              class={styles.slider}
              style={{
                '--fill': `${rangePosition(pace(), 0.5, 2) * 100}%`,
                '--notch': `${rangePosition(1, 0.5, 2) * 100}%`
              }}
            >
              <span class={styles.notch} data-part="notch" aria-hidden="true" />
              <input
                data-part="slider"
                aria-label="View scale"
                type="range"
                min="0.5"
                max="2"
                step="0.1"
                value={pace()}
                onInput={(event) => setPace(Number(event.currentTarget.value))}
              />
            </span>
          </label>
          <button data-hint aria-label="Reset view scale" data-part="reset" onClick={() => setPace(1)}>
            ↺
          </button>
        </section>
      </Show>
    </div>
  );
}
