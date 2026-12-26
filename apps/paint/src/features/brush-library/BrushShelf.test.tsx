// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { ok } from 'neverthrow';
import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrushPreset } from './brushPresets';
import { BrushShelf } from './BrushShelf';

vi.mock('@app-game/paint-core/preview/client', () => ({
  attachStrokePreview: () => ({ update: vi.fn(), pause: vi.fn(), dispose: vi.fn() })
}));

let dispose: (() => void) | undefined;
const revealed = vi.fn<(name: string | null) => void>();
beforeEach(() => {
  const observer = class {
    observe() {}
    disconnect() {}
  };
  vi.stubGlobal('IntersectionObserver', observer);
  vi.stubGlobal('ResizeObserver', observer);
  Element.prototype.scrollIntoView = function (this: Element) {
    revealed(this.getAttribute('aria-label'));
  };
});
afterEach(() => {
  dispose?.();
  flush();
  document.body.replaceChildren();
  localStorage.clear();
  revealed.mockReset();
  vi.unstubAllGlobals();
});

it('opens on the brush in use once the library has it, and follows a brush taken up elsewhere', () => {
  const { shelf, setPreset, setPresets } = mount([round]);
  setPreset('b2');
  flush();
  expect(shelf().set).toBe('Basic1');

  // The library arrives after the panel opened.
  setPresets([round, ...pack]);
  flush();
  expect(shelf()).toMatchObject({ set: 'pack3', chosen: ['Dry 2'] });
  expect(shelf().open).toEqual(['Dry']);
  expect(revealed).toHaveBeenLastCalledWith('Dry 2');

  // Looking through another set, the shelf stays there for a brush chosen in it.
  press('Basic');
  expect(shelf().set).toBe('Basic1');
  brush('Round').click();
  flush();
  expect(shelf()).toMatchObject({ set: 'Basic1', chosen: ['Round'] });
  setPreset('w1');
  flush();
  expect(shelf()).toMatchObject({ set: 'pack3', chosen: ['Wet 1'], open: ['Wet'] });
});

it('marks what a brush does where that is not painting', () => {
  const tool = (type: string) => ({ engine: { id: 'abr', settings: { values: { tool: { type } } } } });
  mount([
    round,
    { ...round, id: 'e', name: 'Rubber', settings: { tool: 'eraser' } },
    { ...round, id: 's', name: 'Finger', settings: tool('SmTl') },
    { ...round, id: 'm', name: 'Oil', settings: tool('MixB') },
    { ...round, id: 'p', name: 'Ink', settings: tool('PbTl') }
  ]);
  const kinds = [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.querySelector('[data-kind]')?.getAttribute('data-kind') ?? ''
  );
  expect(kinds).toEqual(['', 'eraser', 'smudge', 'mixer', '']);
  expect(brush('Finger').title).toBe('Finger · Smudge');
});

it('shows a brush imported twice once, with the copy in use standing for it', () => {
  const copy: BrushPreset = { ...pack[0]!, id: 'old', groupPath: undefined };
  const { setPreset, own, pin, shelf } = mount([round, copy, ...pack]);
  setPreset('old');
  flush();
  expect(shelf()).toMatchObject({ set: 'pack3', chosen: ['Dry 1'] });
  expect(document.querySelectorAll('[role="option"][aria-label="Dry 1"]')).toHaveLength(1);
  // The board holds the other copy.
  expect(bar('On the board').getAttribute('aria-pressed')).toBe('true');
  bar('On the board').click();
  expect(pin.toggle).toHaveBeenCalledWith('b1');

  bar('Delete').click();
  expect(own.remove.mock.calls).toEqual([['b1'], ['old', 'b2']]);
});

it('renames and deletes the brush in use, and brings a deleted one back', () => {
  const { own, setPreset, setDeleting } = mount([round, ...pack]);
  expect(document.querySelector('[aria-label="Rename"]')).toBeNull();
  setPreset('b1');
  flush();
  bar('Rename').click();
  flush();
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Brush name"]')!;
  field.value = ' Dry ink ';
  field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  flush();
  expect(own.rename).toHaveBeenCalledWith('b1', 'Dry ink');

  setDeleting(new Map([['b2', 1]]));
  flush();
  expect(document.querySelector('[role="status"]')!.textContent).toBe('Dry 2 deletedUndo');
  expect(document.querySelector('[role="option"][aria-label="Dry 2"]')).toBeNull();
  document.querySelector<HTMLButtonElement>('[role="status"] button')!.click();
  expect(own.undo).toHaveBeenCalledWith('b2');
});

const round: BrushPreset = { id: 'round', name: 'Round', builtIn: true, settings: {}, resourceIds: [] };
const pack = [['b1', 'Dry 1', 'Dry'], ['b2', 'Dry 2', 'Dry'], ['w1', 'Wet 1', 'Wet']].map(
  ([id, name, group], index): BrushPreset => ({
    id: id!, name: name!, settings: { size: index + 1 }, resourceIds: [], source: `abr:pack.abr#${index}`,
    groupPath: ['pack', group!]
  })
);

function mount(initial: readonly BrushPreset[]) {
  const [presets, setPresets] = createSignal(initial);
  const [preset, setPreset] = createSignal('round');
  const [deleting, setDeleting] = createSignal<ReadonlyMap<string, number>>(new Map());
  const own = { rename: vi.fn(), remove: vi.fn(), undo: vi.fn() };
  const pin = { isPinned: (id: string) => id === 'b1', toggle: vi.fn() };
  dispose = render(
    () => (
      <BrushShelf
        presets={presets()}
        drawn={(shown) => shown}
        recent={[]}
        favorites={{ ids: [], toggle: vi.fn() }}
        preset={preset()}
        resources={async () => ok([])}
        modified={() => false}
        disabled={false}
        searching={false}
        managing={false}
        onChoose={setPreset}
        onSettings={vi.fn()}
        onImport={vi.fn()}
        onExport={vi.fn()}
        onDeleteGroup={vi.fn()}
        own={{ ...own, deleting: deleting() }}
        pin={pin}
      />
    ),
    document.body
  );
  flush();
  return { setPresets, setPreset, setDeleting, own, pin, shelf };
}

/** The set shown, its open sections and the chosen brushes. */
function shelf() {
  const [set, ...sections] = [...document.querySelectorAll('button[aria-expanded]')];
  return {
    set: set!.textContent,
    open: sections
      .filter((section) => section.getAttribute('aria-expanded') === 'true')
      .map((section) => section.querySelector('span')!.textContent),
    chosen: [...document.querySelectorAll('[role="option"][aria-selected="true"]')].map((option) => option.getAttribute('aria-label'))
  };
}

/** Goes to the set `name` by the list of sets. */
function press(name: string) {
  document.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click();
  flush();
  [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Brush sets"] [role="option"]')]
    .find((option) => option.querySelector('span')!.textContent === name)!
    .click();
  flush();
}

const brush = (name: string) => document.querySelector<HTMLButtonElement>(`[role="option"][aria-label="${name}"]`)!;
const bar = (name: string) => document.querySelector<HTMLButtonElement>(`footer [aria-label="${name}"]`)!;
