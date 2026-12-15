import { useParams, useSearchParams } from '@solidjs/router';
import { createEffect, createMemo, createSignal, For, Loading, Show } from 'solid-js';
import { agentBrief, debugPrompt, frameTime } from './agentBrief';
import { describeEasing, type Easing } from './easings';
import type { FeaturePart } from './feature';
import { entryOf, storyboardImage, type LibraryEntry } from './library';
import styles from './pages.module.css';
import { hrefOf, referencePath } from './paths';
import { Stage } from './story/Stage';
import type { FrameTiming } from './story/story';
import { namespaceOf, tags } from './tags';

/**
 * A feature's page: the demo playing its story, the names it goes by, the anatomy, storyboard and motion, the article
 * and the source of the headless implementation, with a brief and a debug prompt to copy for an agent. With `?storyboard` it shows only the demo at a fixed size and plays the story once,
 * handing each frame to `window.uiReferenceFrame`, for `scripts/storyboards.mjs`.
 */
export default function FeaturePage() {
  const params = useParams<{ slug: string }>();
  const [search] = useSearchParams<{ storyboard?: string }>();
  const entry = createMemo(() => entryOf(params.slug));

  return (
    <Show
      when={entry()}
      keyed
      fallback={
        <main class={styles.page}>
          <p class={styles.empty}>
            No feature “{params.slug}”. <a href={referencePath}>All features</a>
          </p>
        </main>
      }
    >
      {(found) => (
        <Show when={search.storyboard === undefined} fallback={<StoryboardCapture entry={found} />}>
          <Article entry={found} />
        </Show>
      )}
    </Show>
  );
}

/**
 * The feature itself: names, the demo with its parts numbered, the anatomy, storyboard and motion, the article with
 * the pitfalls, the neighbours and the code, and the two prompts an agent needs, to build it and to fix it.
 */
function Article(props: { entry: LibraryEntry }) {
  const feature = () => props.entry.feature;
  const folder = () => `apps/ui-reference/features/${props.entry.slug}/`;
  const [run, setRun] = createSignal({});
  const [variant, setVariant] = createSignal(props.entry.feature.variants?.[0]);
  const [numbered, setNumbered] = createSignal(false);
  /** The part the reader points at in the anatomy, outlined on the demo. */
  const [pointed, setPointed] = createSignal<string>();
  const [files, setFiles] = createSignal<{ readme: string; sources: { name: string; text: string }[] }>();
  // Loaded up front, so the copy buttons write the clipboard within the click, as Safari requires.
  void Promise.all([props.entry.readme(), props.entry.sources()]).then(([readme, sources]) =>
    setFiles({ readme, sources })
  );
  const brief = () => {
    const loaded = files();
    return loaded && agentBrief(props.entry, loaded, location.origin);
  };

  return (
    <main class={styles.page}>
      <nav class={styles.crumbs}>
        <a href={referencePath}>UI Reference</a>
      </nav>
      <header class={styles.featureHead}>
        <h1 class={styles.title}>{feature().title}</h1>
        <p class={styles.lede}>{feature().summary}</p>
        <Show when={feature().aliases.length}>
          <p class={styles.aliases}>
            Also called{' '}
            <For each={feature().aliases}>
              {(alias, index) => (
                <>
                  {index() ? ', ' : ''}
                  <b>{alias.name}</b>
                  {alias.where ? ` (${alias.where})` : ''}
                </>
              )}
            </For>
          </p>
        </Show>
        <div class={styles.tileTags}>
          <For each={feature().tags}>
            {(tag) => (
              <a
                class={styles.tag}
                data-namespace={namespaceOf(tag)}
                href={`${referencePath}?q=${encodeURIComponent(tag)}`}
                title={tags[tag]}
              >
                {tag}
              </a>
            )}
          </For>
        </div>
        <div class={styles.agentBar}>
          <CopyButton
            primary
            label="Copy for an agent"
            title="The whole feature as markdown: names, anatomy, article, motion, storyboard, pitfalls and code."
            text={brief}
          />
          <CopyButton
            label="Copy debug prompt"
            title="The known pitfalls as causes to rule out, ending with “The symptom:” for you to fill in."
            text={() => debugPrompt(props.entry, location.origin)}
          />
          <a
            class={styles.ghostButton}
            href={brief() && `data:text/markdown;charset=utf-8,${encodeURIComponent(brief()!)}`}
            download={`${props.entry.slug}.md`}
          >
            Download .md
          </a>
          <code>{folder()}</code>
        </div>
      </header>

      <section class={styles.demoRow}>
        <div class={styles.demo}>
          <Show when={feature().variants}>
            {(variants) => (
              <div class={styles.variants} role="group" aria-label="Variants">
                <For each={variants()}>
                  {(option) => (
                    <button
                      class={styles.ghostButton}
                      aria-pressed={variant()?.id === option.id ? 'true' : 'false'}
                      title={option.note}
                      onClick={() => setVariant(option)}
                    >
                      {option.name}
                    </button>
                  )}
                </For>
                <span>{variant()?.note}</span>
              </div>
            )}
          </Show>
          {/* Replay, or another variant, makes a new run object, which mounts a fresh stage. */}
          <For each={[{ run: run(), variant: variant() }]}>
            {(current) => {
              const Demo = props.entry.Demo;
              const id = current.variant?.id;
              return (
                <Stage
                  class={styles.demoStage}
                  demo={() => <Demo variant={id} />}
                  story={current.variant?.story ?? feature().story}
                  play
                  loop
                >
                  <PartCallouts parts={feature().parts} numbered={numbered()} pointed={pointed()} />
                </Stage>
              );
            }}
          </For>
          <div class={styles.demoBar}>
            <span>Live demo. The pointer is scripted; take over with your own.</span>
            <span class={styles.demoActions}>
              <Show when={feature().parts.length}>
                <button
                  class={styles.ghostButton}
                  aria-pressed={numbered() ? 'true' : 'false'}
                  onClick={() => setNumbered(!numbered())}
                >
                  Number the parts
                </button>
              </Show>
              <button class={styles.button} onClick={() => setRun({})}>
                Replay
              </button>
            </span>
          </div>
        </div>
        <Show when={feature().parts.length}>
          <section class={styles.anatomy}>
            <h2 class={styles.sectionTitle}>Anatomy</h2>
            <ol class={styles.parts}>
              <For each={feature().parts}>
                {(part) => (
                  <li
                    onPointerEnter={() => setPointed(part.part)}
                    onPointerLeave={() => setPointed(undefined)}
                    data-pointed={pointed() === part.part ? '' : undefined}
                  >
                    <b>{part.name}</b> <code>{part.part}</code>
                    <span>{part.role}</span>
                    <Show when={part.phrase}>{(phrase) => <i>“{phrase()}”</i>}</Show>
                  </li>
                )}
              </For>
            </ol>
          </section>
        </Show>
      </section>

      <Show when={props.entry.storyboard}>
        {(storyboard) => (
          <section>
            <h2 class={styles.sectionTitle}>Storyboard</h2>
            <ol class={styles.storyboard}>
              <For each={storyboard().frames}>
                {(frame) => (
                  <li>
                    <img src={storyboardImage(props.entry.slug, frame.image)} alt="" loading="lazy" />
                    <Show when={frameTime(frame)}>{(time) => <small>{time().replace(/: $/, '')}</small>}</Show>
                    <span>{frame.caption}</span>
                  </li>
                )}
              </For>
            </ol>
          </section>
        )}
      </Show>

      <Show when={feature().motion.length}>
        <section>
          <h2 class={styles.sectionTitle}>Motion</h2>
          <div class={styles.tableScroll}>
            <table class={styles.motion}>
              <thead>
                <tr>
                  <th>Part</th>
                  <th>When</th>
                  <th>Property</th>
                  <th>Change</th>
                  <th>Duration</th>
                  <th>Delay</th>
                  <th>Easing</th>
                </tr>
              </thead>
              <tbody>
                <For each={feature().motion}>
                  {(motion) => (
                    <tr>
                      <td>
                        <code>{motion.part}</code>
                      </td>
                      <td>{motion.when}</td>
                      <td>
                        <code>{motion.property}</code>
                      </td>
                      <td>{motion.change}</td>
                      <td>{motion.durationMs} ms</td>
                      <td>
                        {[motion.delayMs && `${motion.delayMs} ms`, motion.staggerMs && `+${motion.staggerMs} ms each`]
                          .filter(Boolean)
                          .join(', ') || '—'}
                      </td>
                      <td>
                        <EasingCell easing={motion.easing} />
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </section>
      </Show>

      <div class={styles.columns}>
        <article class={styles.article}>
          <Show when={props.entry.Article} keyed>
            {(Content) => (
              <Loading fallback={<p class={styles.muted}>Loading…</p>}>
                <Content />
              </Loading>
            )}
          </Show>
          <Show when={feature().pitfalls.length}>
            <h2>Pitfalls</h2>
            <ul>
              <For each={feature().pitfalls}>
                {(pitfall) => (
                  <li>
                    <b>{pitfall.rule}</b> {pitfall.why}
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </article>

        <aside class={styles.facts}>
          <Show when={feature().misnomers.length}>
            <h2 class={styles.sectionTitle}>How people describe it</h2>
            <ul class={styles.misnomers}>
              <For each={feature().misnomers}>{(text) => <li>“{text}”</li>}</For>
            </ul>
          </Show>
          <Show when={feature().related.length}>
            <h2 class={styles.sectionTitle}>Not this? Maybe</h2>
            <ul class={styles.related}>
              <For each={feature().related}>
                {(item) => (
                  <li>
                    <a href={hrefOf(item.slug)}>{entryOf(item.slug)?.feature.title ?? item.slug}</a>
                    <span>{item.relation}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={feature().implementations.length}>
            <h2 class={styles.sectionTitle}>Full implementations here</h2>
            <ul class={styles.related}>
              <For each={feature().implementations}>
                {(item) => (
                  <li>
                    <code>{item.path}</code>
                    <span>{item.label}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={feature().sources.length}>
            <h2 class={styles.sectionTitle}>Sources</h2>
            <ul class={styles.related}>
              <For each={feature().sources}>
                {(item) => (
                  <li>
                    <a href={item.href} target={item.href.startsWith('http') ? '_blank' : undefined} rel="noreferrer">
                      {item.label}
                    </a>
                    <Show when={item.author}>{(author) => <span>{author()}</span>}</Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </aside>
      </div>

      <SourceFiles files={files()?.sources ?? []} />
    </main>
  );
}

/** A button that copies `text` and says so for a moment; it waits, disabled, while the text is not ready. */
function CopyButton(props: { label: string; title: string; text: () => string | undefined; primary?: boolean }) {
  const [copied, setCopied] = createSignal(false);

  return (
    <button
      class={props.primary ? styles.button : styles.ghostButton}
      title={props.title}
      disabled={!props.text()}
      onClick={async () => {
        await navigator.clipboard.writeText(props.text() ?? '');
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied() ? 'Copied' : props.label}
    </button>
  );
}

/** A curve's name and value, with a small plot of it where it is a cubic Bézier. */
function EasingCell(props: { easing: Easing }) {
  const easing = () => describeEasing(props.easing);
  const points = () => /cubic-bezier\(([^)]+)\)/.exec(easing().value)?.[1]?.split(',').map(Number);

  return (
    <span class={styles.easing}>
      <Show when={points()}>
        {(p) => (
          <svg viewBox="-0.1 -0.6 1.2 2.2" width="22" height="22" aria-hidden="true">
            <path d={`M0 1C${p()[0]} ${1 - p()[1]!} ${p()[2]} ${1 - p()[3]!} 1 0`} />
          </svg>
        )}
      </Show>
      <span>
        {easing().name}
        <code>{easing().value}</code>
      </span>
    </span>
  );
}

/**
 * Numbers on the demo's parts, drawn over the stage it sits in: all of them while `numbered`, and an outline round
 * the `pointed` one. It follows the parts as they move, on every animation frame while it shows anything.
 */
function PartCallouts(props: { parts: readonly FeaturePart[]; numbered: boolean; pointed?: string }) {
  const [layer, setLayer] = createSignal<HTMLElement>();
  const [boxes, setBoxes] = createSignal<
    ({ x: number; y: number; width: number; height: number; badge: { x: number; y: number } } | undefined)[]
  >([]);

  createEffect(
    () => ({ element: layer(), on: props.numbered || props.pointed !== undefined, parts: props.parts }),
    ({ element, on, parts }) => {
      const stage = element?.parentElement;
      if (!stage || !on) {
        setBoxes([]);
        return;
      }

      let frame = 0;
      const measure = () => {
        const origin = stage.getBoundingClientRect();
        const badges: { x: number; y: number }[] = [];
        setBoxes(
          parts.map(({ part }) => {
            const found = stage.querySelector(`[data-part="${part}"]`) ?? stage.querySelector(`[data-part^="${part}"]`);
            const rect = found?.getBoundingClientRect();
            if (!rect || !rect.width || !rect.height) {
              return undefined;
            }

            // The badge sits on the part's corner, but never outside the stage, where it would be cut off.
            const x = Math.max(10, rect.left - origin.left);
            const y = Math.max(10, rect.top - origin.top);
            // Parts that share a corner, such as a page and the button over it, get their numbers side by side.
            let shift = 0;
            while (badges.some((badge) => Math.hypot(badge.x - (x + shift), badge.y - y) < 20)) {
              shift += 22;
            }

            badges.push({ x: x + shift, y });
            return {
              x: rect.left - origin.left,
              y: rect.top - origin.top,
              width: rect.width,
              height: rect.height,
              badge: { x: x - (rect.left - origin.left) + shift, y: y - (rect.top - origin.top) }
            };
          })
        );
        frame = requestAnimationFrame(measure);
      };
      measure();
      return () => cancelAnimationFrame(frame);
    }
  );

  return (
    <div ref={setLayer} class={styles.callouts} aria-hidden="true">
      <For each={boxes()}>
        {(box, index) => (
          <Show when={box}>
            {(at) => (
              <Show when={props.numbered || props.pointed === props.parts[index()]?.part}>
                <span
                  class={styles.callout}
                  data-pointed={props.pointed === props.parts[index()]?.part ? '' : undefined}
                  style={{
                    transform: `translate(${at().x}px, ${at().y}px)`,
                    width: `${at().width}px`,
                    height: `${at().height}px`
                  }}
                >
                  <b style={{ transform: `translate(${at().badge.x}px, ${at().badge.y}px)` }}>{index() + 1}</b>
                </span>
              </Show>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}

/** The folder's implementation, demo and styles, collapsed, as an agent would read them. */
function SourceFiles(props: { files: readonly { name: string; text: string }[] }) {
  return (
    <section>
      <h2 class={styles.sectionTitle}>Source</h2>
      <For each={props.files}>
        {(file) => (
          <details class={styles.source}>
            <summary>
              <code>{file.name}</code>
            </summary>
            <pre>{file.text}</pre>
          </details>
        )}
      </For>
    </section>
  );
}

/**
 * The demo alone, at the size storyboards are taken at, playing its story once and pausing at every frame. The page's
 * animations pause while a picture is taken, so a frame shows the moment its timing names.
 */
function StoryboardCapture(props: { entry: LibraryEntry }) {
  const capture = (window as { uiReferenceFrame?: (caption: string, timing: FrameTiming) => Promise<void> })
    .uiReferenceFrame;
  const done = (window as { uiReferenceDone?: () => void }).uiReferenceDone;
  const takeFrame = async (caption: string, timing: FrameTiming) => {
    const running = document.getAnimations().filter((animation) => animation.playState === 'running');
    running.forEach((animation) => animation.pause());
    await capture?.(caption, timing);
    running.forEach((animation) => animation.play());
  };

  return (
    <div class={styles.capture} data-storyboard-stage>
      <Stage
        class={styles.captureStage}
        demo={props.entry.Demo}
        story={props.entry.feature.variants?.[0]?.story ?? props.entry.feature.story}
        play
        preview
        onFrame={takeFrame}
        onEnd={() => done?.()}
      />
    </div>
  );
}
