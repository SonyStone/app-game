// @vitest-environment jsdom
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPaintShortcuts } from '../../features/operators';
import { LegoServicesContext } from './LegoServices';
import { PartFrame } from './PartFrame';
import { createTestServices } from './testServices';

/**
 * The layer-edit rule (see `createEditSession`) as a table: every editor bound to a layer, against each way the
 * selection can move under an edit. Each editor is driven through its real events by a rig with the same few moves.
 */
const disposers: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // jsdom has no popovers: opening one only has to succeed.
  HTMLElement.prototype.showPopover ??= function () {};
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  document.body.replaceChildren();
  localStorage.clear();
});

/** The editors with a draft, and what each one is typed, how it reads it back and what a commit writes. */
const drafted = [
  { editor: 'scrub', draft: '37', other: '60', patch: (text: string) => ({ opacity: Number(text) / 100 }) },
  { editor: 'keypad', draft: '37', other: '60', patch: (text: string) => ({ opacity: Number(text) / 100 }) },
  { editor: 'name', draft: 'Draft', other: 'Other', patch: (text: string) => ({ name: text }) }
] as const;

describe.each(drafted)('$editor', ({ editor, draft, other, patch }) => {
  it('follows the selection while clean: it shows the layer now selected and a commit lands there', () => {
    const rig = mountRig(editor);
    rig.open();
    rig.select(rig.b);
    expect(rig.shown()).toBe(rig.baseline.b);

    rig.type(draft);
    rig.commit();
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.b, patch: patch(draft) }]);
  });

  it('keeps a dirty edit on its layer when the selection moves, commits there only, then starts afresh', () => {
    const rig = mountRig(editor);
    rig.type(draft);
    rig.select(rig.b);
    expect(rig.shown()).toBe(draft);

    rig.commit();
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.a, patch: patch(draft) }]);
    expect(rig.shown()).toBe(rig.baseline.b);

    // The next input is a new session on the layer displayed now.
    rig.type(other);
    rig.commit();
    expect(rig.writes().at(-1)).toEqual({ type: 'update', id: rig.b, patch: patch(other) });
    expect(rig.writes()).toHaveLength(2);
  });

  it('discards a dirty edit whose layer is deleted, writing nowhere, and the next edit is the displayed layer’s', () => {
    const rig = mountRig(editor, { sameNames: true });
    rig.type(draft);
    rig.remove(rig.a);
    expect(rig.shown()).toBe(rig.baseline.b);

    rig.commit();
    expect(rig.writes()).toEqual([]);
    expect(rig.shown()).toBe(rig.baseline.b);

    rig.type(other);
    rig.commit();
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.b, patch: patch(other) }]);
  });

  it('cancels with Escape and goes no further, so an open File menu stays for the next Escape', () => {
    const rig = mountRig(editor);
    rig.type(draft);
    rig.select(rig.b);
    const escape = rig.escape();
    expect(escape.defaultPrevented).toBe(true);
    expect(rig.closePanel).not.toHaveBeenCalled();
    expect(rig.shown()).toBe(rig.baseline.b);

    rig.commit();
    expect(rig.writes()).toEqual([]);
    // The chain is wired: an Escape that reaches the window closes the menu.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(rig.closePanel).toHaveBeenCalledOnce();
  });
});

describe.each(['scrub', 'keypad'] as const)('%s steps', (editor) => {
  it('step from the draft of the layer the edit began on, however the selection moved, and commit there only', () => {
    const rig = mountRig(editor);
    rig.type('37');
    rig.select(rig.b);
    rig.step(-1);
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.a, patch: { opacity: 0.36 } }]);
    // The step ends the session, and the field shows the layer selected.
    expect(rig.shown()).toBe(rig.baseline.b);
    expect(rig.layerOpacity(rig.b)).toBe(0.5);
  });
});

describe('scrub, with the keyboard on the field', () => {
  it('steps the layer shown when nothing was typed, and the next edit follows the selection again', () => {
    const rig = mountRig('scrub');
    rig.open();
    rig.select(rig.b);
    rig.step(-1);
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.b, patch: { opacity: 0.49 } }]);

    rig.select(rig.a);
    rig.step(1);
    // A is at 100 %, the top of its range: nothing to write.
    expect(rig.writes()).toHaveLength(1);
  });

  // The four majors of the re-check, as they were reported.
  it('Astra 1: 37 typed on A (100 %), B (100 %) selected with the field focused, Arrow Down steps A’s draft', () => {
    const rig = mountRig('scrub', { bOpacity: 1 });
    rig.open();
    rig.type('37');
    rig.select(rig.b);
    rig.step(-1);
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.a, patch: { opacity: 0.36 } }]);
    expect(rig.layerOpacity(rig.b)).toBe(1);
  });

  it('Astra 2: focus on A, B (displayed 50) selected, 40 typed and the field left writes 40 % to B', () => {
    const rig = mountRig('scrub');
    rig.open();
    rig.select(rig.b);
    expect(rig.shown()).toBe('50');
    rig.type('40');
    rig.blur();
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.b, patch: { opacity: 0.4 } }]);
  });

  it('Astra 2, after an arrow commit: the layer the next typed value lands on is the one shown, not the old one', () => {
    const rig = mountRig('scrub');
    rig.open();
    rig.step(-1);
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.a, patch: { opacity: 0.99 } }]);
    rig.select(rig.b);
    rig.type('40');
    rig.blur();
    expect(rig.writes().at(-1)).toEqual({ type: 'update', id: rig.b, patch: { opacity: 0.4 } });
    expect(rig.writes()).toHaveLength(2);
  });
});

describe('name', () => {
  it('Astra 3: Escape during a rename does not also close the File menu', () => {
    const rig = mountRig('name');
    rig.type('Draft');
    const escape = rig.escape();
    expect(escape.defaultPrevented).toBe(true);
    expect(rig.closePanel).not.toHaveBeenCalled();
  });

  it('Astra 4: committing a rename of a deleted layer does not rename the same-named layer that survived', () => {
    const rig = mountRig('name', { sameNames: true });
    rig.type('Renamed');
    rig.remove(rig.a);
    rig.commit();
    rig.blur();
    expect(rig.writes()).toEqual([]);
    expect(rig.shown()).toBe('Same');
  });

  it('restores the name shown for a blank entry, ending the edit', () => {
    const rig = mountRig('name');
    rig.type('   ');
    rig.commit();
    expect(rig.writes()).toEqual([]);
    expect(rig.shown()).toBe('Alpha');
  });

  it('commits a typed name when the field is left, once', () => {
    const rig = mountRig('name');
    rig.type('Left');
    rig.select(rig.b);
    rig.blur();
    rig.blur();
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.a, patch: { name: 'Left' } }]);
  });
});

/** The blend picker has no draft: its list is clean until the pick, which is one event. */
describe('blend', () => {
  it('follows the selection while its list is open, and a pick lands on the layer shown', () => {
    const rig = mountRig('blend');
    rig.open();
    expect(rig.shown()).toBe('Normal');
    rig.select(rig.b);
    expect(rig.shown()).toBe('Screen');

    rig.pick('multiply');
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.b, patch: { blend: 'multiply' } }]);
  });

  it('lands a pick on the layer shown after the one it was opened for is deleted', () => {
    const rig = mountRig('blend');
    rig.open();
    rig.remove(rig.a);
    rig.pick('multiply');
    expect(rig.writes()).toEqual([{ type: 'update', id: rig.b, patch: { blend: 'multiply' } }]);
  });

  it('closes its list with Escape and goes no further', () => {
    const rig = mountRig('blend');
    rig.open();
    const escape = rig.escape();
    expect(escape.defaultPrevented).toBe(true);
    expect(rig.closePanel).not.toHaveBeenCalled();
    expect(rig.writes()).toEqual([]);
  });
});

type Editor = 'scrub' | 'keypad' | 'name' | 'blend';

/**
 * Mounts `editor` against a reactive document of layers A (selected, 100 %, named Alpha) and B (`bOpacity`, 50 % by
 * default, named Beta, Screen), with the Escape chain of the editor's shortcuts on the window: its `closePanel` is
 * what an open File menu answers to.
 */
function mountRig(editor: Editor, options: { bOpacity?: number; sameNames?: boolean } = {}) {
  const created = createRoot((dispose) => {
    disposers.push(dispose);
    return createTestServices();
  });
  const doc = createDocument();
  const a = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  const b = doc.state().activeId;
  doc.changeLayer({
    type: 'update',
    id: a,
    patch: { name: options.sameNames ? 'Same' : 'Alpha', opacity: 1 }
  });
  doc.changeLayer({
    type: 'update',
    id: b,
    patch: { name: options.sameNames ? 'Same' : 'Beta', opacity: options.bOpacity ?? 0.5, blend: 'screen' }
  });
  doc.changeLayer({ type: 'select', id: a });
  const sync = () => {
    created.setLayerState(doc.state());
    flush();
  };
  created.spies.layerAction.mockImplementation((action) => {
    doc.changeLayer(action);
    sync();
  });
  sync();

  const closePanel = vi.fn(() => true);
  disposers.push(
    createRoot((dispose) => {
      createPaintShortcuts({ closePanel, operators: { canRun: () => false, dispatch: vi.fn() } as never });
      return dispose;
    })
  );

  const host = document.createElement('div');
  document.body.append(host);
  const slider = editor === 'keypad' || editor === 'blend';
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={created.services}>
          <PartFrame
            kind={
              editor === 'name' ? 'layers:name' : editor === 'blend' ? 'layers:blend' : 'value:layer-opacity'
            }
            span={editor === 'name' ? { columns: 4, rows: 1 } : { columns: slider ? 4 : 2, rows: 1 }}
            look={editor === 'scrub' ? 'number' : editor === 'keypad' ? 'slider' : undefined}
          />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();

  const settle = () => flush();
  const input = () => host.querySelector('input') as HTMLInputElement;
  const keypad = () => document.querySelector<HTMLElement>('[popover][role="dialog"]');
  const trigger = () => host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!;
  const press = (target: Element, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 0 });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
    target.dispatchEvent(event);
    settle();
  };
  const key = (target: Element, name: string) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    settle();
    return event;
  };
  const click = (target: Element | null | undefined) => {
    (target as HTMLElement).click();
    settle();
  };
  const digits = (text: string) => {
    for (const character of text) {
      click(keypad()!.querySelector(`[data-key="${character}"]`));
    }
  };

  if (editor === 'scrub') {
    input().setPointerCapture = vi.fn();
    input().hasPointerCapture = vi.fn(() => true);
  }

  const rig = {
    a,
    b,
    closePanel,
    /** What each layer shows when displayed. */
    baseline: {
      b: editor === 'name' ? (options.sameNames ? 'Same' : 'Beta') : editor === 'blend' ? 'Screen' : '50'
    },
    layerOpacity: (id: string) => doc.state().layers.find((layer) => layer.id === id)!.opacity,
    select(id: string) {
      doc.changeLayer({ type: 'select', id });
      sync();
    },
    remove(id: string) {
      doc.changeLayer({ type: 'delete', id });
      sync();
    },
    /** What the editor shows: the field's text, the keypad's value, or the blend button's mode name. */
    shown() {
      if (editor === 'blend') {
        return trigger().textContent?.trim();
      }

      if (editor === 'keypad') {
        // A closed keypad leaves the chip, which shows the value of the layer selected.
        return keypad()
          ? keypad()!.querySelector('output span')!.textContent
          : host.querySelector('[data-value-chip]')!.textContent?.replace('%', '');
      }

      return input().value;
    },
    writes: () => created.spies.layerAction.mock.calls.map(([action]) => action),
    /** The first input of a session that changes nothing yet: the field takes the keyboard, the keypad or list opens. */
    open() {
      if (editor === 'blend') {
        click(trigger());
      } else if (editor === 'keypad') {
        const chip = host.querySelector<HTMLElement>('[data-value-chip]')!;
        press(chip, 'pointerdown');
        press(chip, 'pointerup');
      } else {
        input().focus();
        settle();
      }
    },
    /** Types `text` into the field, or keys it into the keypad, opening either first if need be. */
    type(text: string) {
      if (editor === 'keypad') {
        if (!keypad()) {
          rig.open();
        }

        digits(text);
        return;
      }

      if (document.activeElement !== input()) {
        rig.open();
      }

      input().value = text;
      input().dispatchEvent(new Event('input', { bubbles: true }));
      settle();
    },
    /** An Up (+1) or Down (-1) step, which commits: the keypad's nudge key then OK. */
    step(direction: 1 | -1) {
      if (editor === 'keypad') {
        if (!keypad()) {
          rig.open();
        }

        click(keypad()!.querySelector(`[data-key="nudge-${direction > 0 ? 'up' : 'down'}"]`));
        rig.commit();
        return;
      }

      if (document.activeElement !== input()) {
        rig.open();
      }

      key(input(), direction > 0 ? 'ArrowUp' : 'ArrowDown');
    },
    /** Enter, OK or the change event a browser sends when the field is left. */
    commit() {
      if (editor === 'keypad') {
        // Escape or Cancel closed it: there is nothing left to confirm.
        if (keypad()) {
          click([...keypad()!.querySelectorAll('button')].find((button) => button.textContent === 'OK'));
        }

        return;
      }

      input().dispatchEvent(new Event('change', { bubbles: true }));
      settle();
    },
    blur() {
      input().blur();
      settle();
    },
    pick(mode: string) {
      click(document.querySelector(`[role="option"][data-item="${mode}"]`));
    },
    /** Escape where the keyboard is: in the field, the keypad's card or the open list. */
    escape() {
      const target =
        editor === 'keypad'
          ? keypad()!
          : editor === 'blend'
            ? document.querySelector('[role="option"][aria-selected="true"]')!
            : input();
      return key(target, 'Escape');
    }
  };

  rig.writes();
  created.spies.layerAction.mockClear();
  return rig;
}
