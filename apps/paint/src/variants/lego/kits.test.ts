// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import type { Panel } from './board';
import { createKits, sameLayout, unpackKit } from './kits';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }

  flush();
  localStorage.clear();
});

it('copies a kit with fresh ids, its owned panels pointed at the copies of their owners', () => {
  const part = (id: string, kind: string) => ({ id, kind, cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } });
  const kit = {
    parts: [part('swatch', 'color:swatch')],
    owned: [{ owner: 'swatch', parts: [part('disc', 'color:wheel')] }]
  };

  const first = unpackKit(kit);
  const second = unpackKit(kit);

  expect(first.parts[0]!.id).not.toBe('swatch');
  expect(first.parts[0]!.id).not.toBe(second.parts[0]!.id);
  expect(first.panels).toHaveLength(1);
  expect(first.panels[0]!.owner).toBe(first.parts[0]!.id);
  expect(first.panels[0]!.parts[0]!.kind).toBe('color:wheel');
  expect(first.panels[0]!.parts[0]!.id).not.toBe('disc');
});

it('tells parts laid out the same way apart from others, whatever their ids or place', () => {
  const at = (id: string, kind: string, column: number, row: number) => ({
    id,
    kind,
    cell: { column, row },
    span: { columns: 2, rows: 1 }
  });

  const kit = [at('a', 'value:hue', 0, 0), at('b', 'color:hex', 0, 1)];
  const moved = [at('x', 'color:hex', 5, 4), at('y', 'value:hue', 5, 3)];
  const swapped = [at('x', 'color:hex', 5, 3), at('y', 'value:hue', 5, 4)];

  expect(sameLayout(moved)).toBe(sameLayout(kit));
  expect(sameLayout(swapped)).not.toBe(sameLayout(kit));
});

it('keeps the floating flag and independent kit name with nested folder placement', async () => {
  const { kitOf } = await import('./kits');
  const part = (id: string) => ({
    id,
    kind: 'color:swatch',
    cell: { column: 0, row: 0 },
    span: { columns: 1, rows: 1 }
  });
  const panel = {
    id: 'main',
    at: { x: 0.2, y: 0.3 },
    floating: true as const,
    parts: [part('owner')]
  };
  const folder = {
    id: 'folder',
    owner: 'owner',
    at: { x: 0, y: 0 },
    offset: { column: 4, row: 5 },
    parts: [part('child')]
  };
  const kit = kitOf({ panels: [panel, folder] }, panel, 'Saved tools');
  expect(kit.floating).toBe(true);
  expect(kit.name).toBe('Saved tools');
  expect(kit.owned[0]!.floating).toBeUndefined();
  const first = unpackKit(kit);
  const second = unpackKit(kit);
  expect(first.floating).toEqual(kit.floating);
  expect(first.panels[0]!.owner).toBe(first.parts[0]!.id);
  expect(first.panels[0]!.offset).toEqual(folder.offset);
  expect(second.panels[0]!.owner).not.toBe(first.panels[0]!.owner);
});

it('unpacks floating entries without owners at a fresh drop position', () => {
  const first = unpackKit({
    parts: [],
    owned: [{ floating: true, parts: [] }]
  });
  expect(first.panels[0]!.owner).toBeUndefined();
  expect(first.panels[0]!.floating).toBe(true);
  expect(first.panels[0]!.at).toEqual({ x: 0, y: 0 });
});

it('finds a kit kept in the same event, so Keep as kit lights the new kit at once', () => {
  const kits = createRoot((dispose) => {
    disposers.push(dispose);
    return createKits();
  });
  flush();
  const panel: Panel = {
    id: 'panel',
    at: { x: 0, y: 0 },
    parts: [{ id: 'undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
  };
  const kept = kits.save({ panels: [panel] }, panel, 'Kept');
  expect(kits.findSame(panel.parts)?.id).toBe(kept.id);
});
