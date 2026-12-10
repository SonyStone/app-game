// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { disposeRoots, inRoot, published } from '../../testing/ownedRoots';
import { createWorkspace } from './createWorkspace';
import { defaultLayout } from './layout';

afterEach(() => {
  disposeRoots();
  localStorage.clear();
});

it('composes layout changes made in one event and remembers them', () => {
  const workspace = inRoot(createWorkspace);
  const shown = published(() => workspace.layout());
  flush();

  workspace.setDock('left');
  workspace.toggleCollapsed('layers');
  workspace.setSizes({ color: 300 });
  const expected = {
    ...defaultLayout(),
    dock: 'left',
    sizes: { ...defaultLayout().sizes, color: 300 },
    collapsed: { ...defaultLayout().collapsed, layers: true }
  };
  expect(workspace.layout()).toEqual(expected);
  expect(shown()).toEqual(defaultLayout());
  flush();

  expect(shown()).toEqual(expected);
  expect(inRoot(createWorkspace).layout()).toEqual(expected);
});
