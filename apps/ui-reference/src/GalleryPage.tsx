import { createEventListener } from '@solid-primitives/event-listener';
import { useSearchParams } from '@solidjs/router';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { library, type LibraryEntry } from './library';
import styles from './pages.module.css';
import { hrefOf } from './paths';
import { formatQuery, matchesQuery, parseQuery, type SearchTerm } from './search';
import { Stage } from './story/Stage';
import { namespaceOf, tags, type TagName } from './tags';

/**
 * The reference's front page, as on a booru: a search box that turns terms into chips, the tag cloud under it and a
 * grid of square previews that play while on screen. The query lives in the address, `?q=`, so a search is a link.
 */
export default function GalleryPage() {
  const [params, setParams] = useSearchParams<{ q?: string }>();
  /** The tile a touch or pen opened the details of; a second tap on it opens the feature. */
  const [selected, setSelected] = createSignal<string>();
  createEventListener(document, 'pointerdown', (event) => {
    if (event.isTrusted && !(event.target as Element).closest?.('[data-selected]')) {
      setSelected(undefined);
    }
  });
  const terms = createMemo(() => parseQuery(params.q ?? ''));
  const found = createMemo(() => library.filter((entry) => matchesQuery(entry.feature, terms())));
  const [draft, setDraft] = createSignal('');
  /** Whether a narrow screen shows the tag cloud, which there stays folded behind a button. */
  const [cloudOpen, setCloudOpen] = createSignal(false);
  const setTerms = (next: readonly SearchTerm[]) => setParams({ q: formatQuery(next) || undefined });
  const addTerm = (text: string) => {
    const added = parseQuery(text);
    if (added.length) {
      setTerms([...terms().filter((term) => !added.some((add) => add.value === term.value)), ...added]);
    }
  };
  const commitDraft = () => {
    addTerm(draft());
    setDraft('');
  };

  return (
    <main class={styles.page}>
      <header class={styles.masthead}>
        <h1 class={styles.title}>UI Reference</h1>
        <p class={styles.lede}>
          UI and UX features by name, with a working headless demo, how to build them and what goes wrong. Give an agent
          the link or the folder and say “like this”.
        </p>
        <div class={styles.search}>
          <For each={terms()}>
            {(term) => (
              <span class={styles.chip} data-kind={term.kind} data-negated={term.negated ? '' : undefined}>
                <button
                  class={styles.chipLabel}
                  title={term.negated ? 'Include instead' : 'Exclude instead'}
                  onClick={() =>
                    setTerms(terms().map((other) => (other === term ? { ...term, negated: !term.negated } : other)))
                  }
                >
                  {term.negated ? '−' : ''}
                  {term.value}
                </button>
                <button
                  class={styles.chipRemove}
                  aria-label={`Remove ${term.value}`}
                  onClick={() => setTerms(terms().filter((other) => other !== term))}
                >
                  ×
                </button>
              </span>
            )}
          </For>
          <input
            class={styles.searchInput}
            list="ui-reference-tags"
            placeholder={terms().length ? 'and…' : 'Search: drawer, input:pen, -overlay, “экран уменьшается”'}
            value={draft()}
            onInput={(event) => {
              const value = event.currentTarget.value;
              if (value.endsWith(',')) {
                addTerm(value);
                setDraft('');
                event.currentTarget.value = '';
              } else {
                setDraft(value);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commitDraft();
              } else if (event.key === 'Backspace' && !draft() && terms().length) {
                const last = terms().at(-1)!;
                setTerms(terms().slice(0, -1));
                setDraft(formatQuery([last]));
              }
            }}
          />
          <datalist id="ui-reference-tags">
            <For each={Object.keys(tags)}>{(tag) => <option value={tag} />}</For>
          </datalist>
        </div>
        <button
          class={styles.cloudToggle}
          aria-expanded={cloudOpen() ? 'true' : 'false'}
          onClick={() => setCloudOpen(!cloudOpen())}
        >
          {cloudOpen() ? 'Hide tags' : 'All tags'}
        </button>
        <TagCloud open={cloudOpen()} entries={found()} onPick={(tag, exclude) => addTerm((exclude ? '-' : '') + tag)} />
      </header>

      <div class={styles.gridBar}>
        <span>
          {found().length} of {library.length}
        </span>
      </div>
      <Show
        when={found().length}
        fallback={<p class={styles.empty}>Nothing matches. Remove a chip or search by your own words.</p>}
      >
        <ul class={styles.grid}>
          <For each={found()}>
            {(entry) => (
              <Tile
                entry={entry}
                selected={selected() === entry.slug}
                onSelect={() => setSelected(entry.slug)}
                onTag={(tag) => addTerm(tag)}
              />
            )}
          </For>
        </ul>
      </Show>
    </main>
  );
}

/**
 * The tags of `entries` with how many carry each, grouped by namespace, plain tags first. A click narrows the search
 * to the tag; Alt-click excludes it. On a narrow screen it shows only while `open`.
 */
function TagCloud(props: {
  open: boolean;
  entries: readonly LibraryEntry[];
  onPick: (tag: TagName, exclude: boolean) => void;
}) {
  const groups = createMemo(() => {
    const counts = new Map<TagName, number>();
    for (const entry of props.entries) {
      for (const tag of entry.feature.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }

    const byNamespace = new Map<string, { tag: TagName; count: number }[]>();
    for (const [tag, count] of counts) {
      const namespace = namespaceOf(tag) ?? '';
      byNamespace.set(namespace, [...(byNamespace.get(namespace) ?? []), { tag, count }]);
    }

    return [...byNamespace]
      .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
      .map(([namespace, list]) => ({
        namespace,
        tags: list.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      }));
  });

  return (
    <div class={styles.cloud} data-open={props.open ? '' : undefined}>
      <For each={groups()}>
        {(group) => (
          <div class={styles.cloudGroup}>
            <For each={group.tags}>
              {(item) => (
                <button
                  class={styles.tag}
                  data-namespace={group.namespace || undefined}
                  title={tags[item.tag] + ' Alt-click to exclude.'}
                  onClick={(event) => props.onPick(item.tag, event.altKey)}
                >
                  {item.tag}
                  <small>{item.count}</small>
                </button>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}

/**
 * A feature's tile: only its preview, playing while on screen. Pointing at it, focusing it or a first tap frames it
 * and unfolds the name, summary and tags below, over the tiles beneath, so the grid never moves; a click, or a second
 * tap, opens the feature. The link lies over the preview rather than around it, so the story's clicks inside the demo
 * never reach it.
 */
function Tile(props: { entry: LibraryEntry; selected: boolean; onSelect: () => void; onTag: (tag: TagName) => void }) {
  /** The kind of pointer that pressed the link, read by the click that follows; empty for the keyboard. */
  let pressedWith = '';

  return (
    <li class={styles.tile} data-selected={props.selected ? '' : undefined}>
      <div class={styles.tileCard}>
        <div class={styles.tilePreview}>
          <Stage
            class={styles.tileStage}
            demo={props.entry.Demo}
            story={props.entry.feature.variants?.[0]?.story ?? props.entry.feature.story}
            play
            loop
            preview
          />
          <a
            class={styles.tileCover}
            href={hrefOf(props.entry.slug)}
            aria-label={props.entry.feature.title}
            onPointerDown={(event) => (pressedWith = event.pointerType)}
            onClick={(event) => {
              const tapped = pressedWith === 'touch' || pressedWith === 'pen';
              pressedWith = '';
              if (tapped && !props.selected) {
                event.preventDefault();
                props.onSelect();
              }
            }}
          />
        </div>
        <div class={styles.tileDetails}>
          <a class={styles.tileTitle} href={hrefOf(props.entry.slug)}>
            {props.entry.feature.title}
          </a>
          <p class={styles.tileSummary}>{props.entry.feature.summary}</p>
          <Show when={props.entry.feature.aliases.length}>
            <p class={styles.tileAliases}>Also: {props.entry.feature.aliases.map((alias) => alias.name).join(', ')}</p>
          </Show>
          <div class={styles.tileTags}>
            <For each={props.entry.feature.tags}>
              {(tag) => (
                <button class={styles.tag} data-namespace={namespaceOf(tag)} onClick={() => props.onTag(tag)}>
                  {tag}
                </button>
              )}
            </For>
          </div>
        </div>
      </div>
    </li>
  );
}
