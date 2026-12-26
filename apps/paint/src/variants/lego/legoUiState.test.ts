import { describe, expect, it } from 'vitest';
import {
  coversDrawing,
  initialLegoUi,
  openLegoModal,
  reduceLegoUi,
  type LegoModal,
  type LegoPopup,
  type LegoUi,
  type LegoUiEvent
} from './legoUiState';

const popup: LegoPopup = { popup: { kind: 'note', text: 'Hi' }, rect: { left: 1, top: 2, width: 3, height: 4 } as DOMRect };
const catalog = (target: 'parts' | 'interface' = 'parts'): LegoModal => ({ kind: 'catalog', target });
const abr: LegoModal = { kind: 'abrViewer' };

function ui(patch: Partial<LegoUi> = {}): LegoUi {
  return { ...initialLegoUi, ...patch };
}

function run(state: LegoUi, ...events: LegoUiEvent[]) {
  return events.reduce(reduceLegoUi, state);
}

describe('reduceLegoUi', () => {
  it.each<{ rule: string; from: LegoUi; events: LegoUiEvent[]; to: LegoUi }>([
    // Modal stack: a closed modal appends, an open one updates its payload in place.
    {
      rule: 'opening a closed modal appends it on top',
      from: ui({ modals: [abr], abrMounted: true }),
      events: [{ type: 'openCatalog', target: 'parts' }],
      to: ui({ modals: [abr, catalog('parts')], abrMounted: true })
    },
    {
      rule: 'opening an open catalog changes its section without restacking',
      from: ui({ modals: [catalog('parts'), abr], abrMounted: true }),
      events: [{ type: 'openCatalog', target: 'interface' }],
      to: ui({ modals: [catalog('interface'), abr], abrMounted: true })
    },
    {
      rule: 'opening an open ABR viewer keeps it where it is',
      from: ui({ modals: [abr, catalog()], abrMounted: true }),
      events: [{ type: 'openAbrViewer' }],
      to: ui({ modals: [abr, catalog()], abrMounted: true })
    },
    // The brush panel's Pen page.
    {
      rule: 'openPen opens the brush panel on its Pen page',
      from: ui(),
      events: [{ type: 'openPen', measure: false }],
      to: ui({ brushPanel: { page: 'pen' } })
    },
    {
      rule: 'openPen on the open Pen page accepts a measurement',
      from: ui({ brushPanel: { page: 'pen' } }),
      events: [{ type: 'openPen', measure: true }],
      to: ui({ brushPanel: { page: 'pen', measuring: true } })
    },
    {
      rule: 'openPen without measure keeps a running measurement',
      from: ui({ brushPanel: { page: 'pen', measuring: true } }),
      events: [{ type: 'openPen', measure: false }],
      to: ui({ brushPanel: { page: 'pen', measuring: true } })
    },
    {
      rule: 'turning from the Pen page drops its measurement',
      from: ui({ brushPanel: { page: 'pen', measuring: true } }),
      events: [{ type: 'toggleBrushPanel', page: 'settings' }],
      to: ui({ brushPanel: { page: 'settings' } })
    },
    {
      rule: 'a measuring report beside another page is ignored',
      from: ui({ brushPanel: { page: 'settings' } }),
      events: [{ type: 'setMeasuring', measuring: true }],
      to: ui({ brushPanel: { page: 'settings' } })
    },
    // ABR viewer lifetime.
    {
      rule: 'the ABR viewer mounts as it opens',
      from: ui(),
      events: [{ type: 'openAbrViewer' }],
      to: ui({ modals: [abr], abrMounted: true })
    },
    {
      rule: 'an ordinary ABR close keeps the lazy viewer mounted',
      from: ui({ modals: [abr], abrMounted: true }),
      events: [{ type: 'closeAbrViewer' }],
      to: ui({ abrMounted: true })
    },
    {
      rule: 'a boundary close unmounts the ABR viewer',
      from: ui({ modals: [catalog(), abr], abrMounted: true }),
      events: [{ type: 'abrViewerFailed' }],
      to: ui({ modals: [catalog()] })
    },
    // Popup clearing.
    {
      rule: 'Options closes the popup as it opens',
      from: ui({ popup }),
      events: [{ type: 'openOptions' }],
      to: ui({ modals: [catalog('interface')] })
    },
    {
      rule: 'the ABR viewer closes the popup as it opens',
      from: ui({ popup }),
      events: [{ type: 'openAbrViewer' }],
      to: ui({ modals: [abr], abrMounted: true })
    },
    {
      rule: 'opening Parts from the Edit bar keeps the popup',
      from: ui({ popup }),
      events: [{ type: 'openCatalog', target: 'parts' }],
      to: ui({ popup, modals: [catalog('parts')] })
    },
    {
      rule: 'an outside press or Done closes the popup',
      from: ui({ popup, openPanel: 'swatch' }),
      events: [{ type: 'closePopup' }],
      to: ui({ openPanel: 'swatch' })
    },
    // Workspace switch and edit transitions.
    {
      rule: 'a workspace switch clears popup and swatch panel and keeps edit mode and the catalog',
      from: ui({ layout: 'editing', popup, openPanel: 'swatch', modals: [catalog()] }),
      events: [{ type: 'switchWorkspace' }],
      to: ui({ layout: 'editing', modals: [catalog()] })
    },
    {
      rule: 'entering edit mode clears popup, swatch panel and catalog, keeping other modals',
      from: ui({ popup, openPanel: 'swatch', modals: [abr, catalog()], abrMounted: true }),
      events: [{ type: 'enterEdit' }],
      to: ui({ layout: 'editing', modals: [abr], abrMounted: true })
    },
    {
      rule: 'leaving edit mode clears popup, swatch panel and catalog',
      from: ui({ layout: 'editing', popup, openPanel: 'swatch', modals: [catalog()] }),
      events: [{ type: 'exitEdit' }],
      to: ui()
    },
    // Escape and Back.
    {
      rule: 'closeTopmost closes the last opened modal first',
      from: ui({ modals: [abr, catalog()], abrMounted: true, popup }),
      events: [{ type: 'closeTopmost' }],
      to: ui({ modals: [abr], abrMounted: true, popup })
    },
    {
      rule: 'closeTopmost closes the ABR viewer and keeps it mounted',
      from: ui({ modals: [catalog(), abr], abrMounted: true }),
      events: [{ type: 'closeTopmost' }],
      to: ui({ modals: [catalog()], abrMounted: true })
    },
    {
      rule: 'closeTopmost then closes the popup',
      from: ui({ layout: 'editing', popup, openPanel: 'swatch' }),
      events: [{ type: 'closeTopmost' }],
      to: ui({ layout: 'editing', openPanel: 'swatch' })
    },
    {
      rule: 'closeTopmost then closes the swatch panel',
      from: ui({ layout: 'editing', openPanel: 'swatch' }),
      events: [{ type: 'closeTopmost' }],
      to: ui({ layout: 'editing' })
    },
    {
      rule: 'closeTopmost then leaves edit mode',
      from: ui({ layout: 'editing' }),
      events: [{ type: 'closeTopmost' }],
      to: ui()
    },
    {
      rule: 'closeTopmost runs the whole chain one step at a time',
      from: ui({ layout: 'editing', popup, openPanel: 'swatch', modals: [catalog(), abr], abrMounted: true }),
      events: Array.from({ length: 6 }, () => ({ type: 'closeTopmost' }) as const),
      to: ui({ abrMounted: true })
    }
  ])('$rule', ({ from, events, to }) => {
    expect(run(from, ...events)).toEqual(to);
  });

  it.each<{ rule: string; from: LegoUi; event: LegoUiEvent }>([
    { rule: 'closeTopmost with nothing open', from: ui(), event: { type: 'closeTopmost' } },
    { rule: 'closing a closed catalog', from: ui(), event: { type: 'closeCatalog' } },
    { rule: 'closing a closed brush panel', from: ui(), event: { type: 'closeBrushPanel' } },
    { rule: 'reopening a catalog on its section', from: ui({ modals: [catalog()] }), event: { type: 'openCatalog', target: 'parts' } },
    { rule: 'exiting edit mode while live', from: ui(), event: { type: 'exitEdit' } },
    { rule: 'a workspace switch with nothing to clear', from: ui({ modals: [catalog()] }), event: { type: 'switchWorkspace' } },
    { rule: 'closing an absent popup', from: ui(), event: { type: 'closePopup' } },
    {
      rule: 'showing the open popup again from fresh objects',
      from: ui({ popup }),
      event: { type: 'showPopup', popup: { popup: { ...popup.popup }, rect: { ...popup.rect } as DOMRect } }
    },
    { rule: 'reopening the same swatch panel', from: ui({ openPanel: 'a' }), event: { type: 'setOpenPanel', owner: 'a' } }
  ])('returns the same state for a no-op: $rule', ({ from, event }) => {
    // Escape falls through to the session's cancel, and Back opens Interface, only when nothing changed.
    expect(reduceLegoUi(from, event)).toBe(from);
  });

  it('replaces the popup for another payload or another anchor rectangle', () => {
    const from = ui({ popup });
    const moved = reduceLegoUi(from, { type: 'showPopup', popup: { ...popup, rect: { ...popup.rect, left: 9 } as DOMRect } });
    expect(moved.popup?.rect.left).toBe(9);
    const other = reduceLegoUi(from, { type: 'showPopup', popup: { ...popup, popup: { kind: 'note', text: 'Bye' } } });
    expect(other.popup?.popup).toEqual({ kind: 'note', text: 'Bye' });
    const kind = reduceLegoUi(from, { type: 'showPopup', popup: { ...popup, popup: { kind: 'part', partKind: 'x' } } });
    expect(kind.popup?.popup).toEqual({ kind: 'part', partKind: 'x' });
  });

  it('keeps the opener only while the popup it opened is the open one', () => {
    const opener = {} as Element;
    const opened = reduceLegoUi(ui(), { type: 'showPopup', popup: { ...popup, opener } });
    expect(opened.popup?.opener).toBe(opener);
    expect(reduceLegoUi(opened, { type: 'closePopup' }).popup).toBeUndefined();
    // The same popup shown again without a control, as the debug host does, drops the opener.
    expect(reduceLegoUi(opened, { type: 'showPopup', popup }).popup?.opener).toBeUndefined();
  });

  it('finds an open modal with its payload', () => {
    const state = ui({ modals: [catalog('interface')] });
    expect(openLegoModal(state, 'catalog')).toEqual(catalog('interface'));
    expect(openLegoModal(state, 'abrViewer')).toBeUndefined();
  });
});

it('calls the pen menu over a clear board and puts it away with edit mode, a modal, a workspace switch or a second call', () => {
  const at = { x: 10, y: 20 };
  const called = reduceLegoUi({ ...initialLegoUi, openPanel: 'color' }, { type: 'togglePenMenu', at });
  expect(called).toMatchObject({ penMenu: at, openPanel: undefined });
  // From a folder of the menu, Escape and the side button go back to it.
  const folder = reduceLegoUi(called, { type: 'setOpenPanel', owner: 'pen-color' });
  for (const type of ['closeTopmost', 'togglePenMenu'] as const) {
    expect(reduceLegoUi(folder, { type, at }), type).toMatchObject({ penMenu: at, openPanel: undefined });
  }

  const closing: LegoUiEvent[] = [
    { type: 'togglePenMenu', at },
    { type: 'closePenMenu' },
    { type: 'closeTopmost' },
    { type: 'enterEdit' },
    { type: 'switchWorkspace' },
    { type: 'toggleBrushPanel', page: 'settings' },
    { type: 'toggleZen' }
  ];
  for (const event of closing) {
    expect(reduceLegoUi(called, event).penMenu, event.type).toBeUndefined();
  }
});

it('keeps Zen mode through Escape and edit mode, and leaves edit mode for it', () => {
  const zen = reduceLegoUi(initialLegoUi, { type: 'toggleZen' });
  expect(zen.zen).toBe(true);
  expect(reduceLegoUi(zen, { type: 'closeTopmost' })).toBe(zen);

  const editing = reduceLegoUi(zen, { type: 'enterEdit' });
  expect(reduceLegoUi(editing, { type: 'exitEdit' })).toEqual(zen);
  expect(reduceLegoUi({ ...editing, zen: false }, { type: 'toggleZen' })).toMatchObject({ layout: 'live', zen: true });
  expect(reduceLegoUi(zen, { type: 'toggleZen' })).toEqual(initialLegoUi);
});

describe('the brush panel', () => {
  const anchor = { left: 10, top: 20, width: 30, height: 30 };

  it('opens on a page over nothing else, changes pages in place and closes on the page it shows', () => {
    const opened = run(ui({ popup, openPanel: 'swatch' }), { type: 'toggleBrushPanel', page: 'library', anchor });
    expect(opened).toEqual(ui({ brushPanel: { page: 'library', anchor } }));
    const settings = run(opened, { type: 'toggleBrushPanel', page: 'settings' });
    expect(settings).toEqual(ui({ brushPanel: { page: 'settings', anchor } }));
    expect(run(settings, { type: 'toggleBrushPanel', page: 'settings' })).toEqual(ui());
  });

  it('lies over the drawing as a popup while it shows a library that is not kept', () => {
    const library = ui({ brushPanel: { page: 'library', anchor } });
    expect(coversDrawing(library)).toBe(true);
    const kept = run(library, { type: 'keepBrushPanel', kept: true });
    expect(coversDrawing(kept)).toBe(false);
    expect(coversDrawing(run(kept, { type: 'keepBrushPanel', kept: false }))).toBe(true);
    // The settings stay beside the drawing, and the library is still kept on the way back.
    const settings = run(kept, { type: 'toggleBrushPanel', page: 'settings' });
    expect(coversDrawing(settings)).toBe(false);
    expect(coversDrawing(run(settings, { type: 'toggleBrushPanel', page: 'library' }))).toBe(false);
  });

  it('closes with Escape after a popup, and with Zen mode, edit mode and a workspace switch', () => {
    const opened = ui({ brushPanel: { page: 'settings', anchor } });
    expect(run(opened, { type: 'toggleZen' }).brushPanel).toBeUndefined();
    const covered = { ...opened, popup };
    expect(run(covered, { type: 'closeTopmost' })).toEqual(opened);
    expect(run(covered, { type: 'closeTopmost' }, { type: 'closeTopmost' })).toEqual(ui());
    expect(run(opened, { type: 'enterEdit' }).brushPanel).toBeUndefined();
    expect(run(opened, { type: 'switchWorkspace' }).brushPanel).toBeUndefined();
  });
});
