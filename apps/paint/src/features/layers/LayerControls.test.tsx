// @vitest-environment jsdom
import { createDocument, type LayerAction } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { layerCommand, LayerList } from './LayerControls';

it('scrolls the active row after selection or order changes, without reacting to unrelated reports', () => {
  const doc = createDocument();
  const [state, setState] = createSignal(doc.state());
  const scroll = vi.fn();
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scroll;
  const host = document.createElement('div');
  document.body.append(host);
  const action = (action: LayerAction) => {
    doc.changeLayer(action);
    setState(doc.state());
    flush();
  };
  const dispose = render(() => <LayerList state={state()} ready onAction={action} />, host);
  try {
    flush();
    scroll.mockClear();
    action({ type: 'add' });
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    expect(scroll.mock.instances[0]).toBe(host.querySelector('[aria-current="true"]')!.parentElement);
    scroll.mockClear();
    action({ type: 'update', id: state().activeId, patch: { opacity: 0.4, name: 'Renamed' } });
    expect(scroll).not.toHaveBeenCalled();
    host.firstElementChild!.dispatchEvent(new Event('scroll'));
    setState(doc.state());
    flush();
    expect(scroll).not.toHaveBeenCalled();
    action({ type: 'select', id: 'layer-1' });
    expect(scroll).toHaveBeenCalledTimes(1);
    action({ type: 'move', id: 'layer-1', direction: 1 });
    expect(scroll).toHaveBeenCalledTimes(2);
    action({ type: 'duplicate', id: 'layer-1' });
    expect(scroll).toHaveBeenCalledTimes(3);
    action({ type: 'delete', id: state().activeId });
    expect(scroll).toHaveBeenCalledTimes(4);
  } finally {
    dispose();
    flush();
    host.remove();
    Element.prototype.scrollIntoView = original;
  }
});

it('offers to merge and to lock only where there are pixels for it, shown with their folders', () => {
  const doc = createDocument();
  const bottom = doc.state().activeId;
  doc.changeLayer({ type: 'add' });
  const offers = (patch: Partial<ReturnType<typeof doc.state>['layers'][number]> = {}, id = bottom) => {
    const state = doc.state();
    const change = <Node extends { id: string }>(node: Node) => (node.id === id ? { ...node, ...patch } : node);
    const seen = { ...state, layers: state.layers.map(change), nodes: state.nodes.map(change) };
    return (['merge-down', 'lock'] as const).map((command) => !layerCommand(command, seen, true).disabled);
  };
  expect(offers()).toEqual([true, true]);
  expect(offers({ visible: false })).toEqual([false, true]);
  // An adjustment below has no pixels to merge into, and one that is active none to lock.
  expect(offers({ isAdjustment: true })).toEqual([false, true]);
  expect(offers({ isAdjustment: true }, doc.state().activeId)).toEqual([true, false]);

  doc.changeLayer({ type: 'group', ids: doc.state().layers.map(({ id }) => id) });
  const folder = doc.state().nodes.find(({ kind }) => kind === 'group')!.id;
  doc.changeLayer({ type: 'select', id: doc.state().layers.at(-1)!.id });
  expect(offers()).toEqual([true, true]);
  doc.changeLayer({ type: 'update', id: folder, patch: { visible: false } });
  expect(offers()).toEqual([false, true]);
});
