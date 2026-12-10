// @vitest-environment jsdom
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import type { Intent } from '../../features/commands';
import { disposeRoots, inRoot, published } from '../../testing/ownedRoots';
import { createRecentCommands } from './createRecentCommands';

afterEach(() => {
  disposeRoots();
  localStorage.clear();
});

it('keeps every command run in one event, newest first and without repeats, and remembers them', () => {
  const recent = inRoot(createRecentCommands);
  const shown = published(() => recent.commands());
  flush();
  const brush: Intent[] = [{ type: 'tool', tool: 'brush' }];
  const eraser: Intent[] = [{ type: 'tool', tool: 'eraser' }];

  recent.remember(brush);
  recent.remember(eraser);
  recent.remember(brush);
  expect(recent.commands()).toEqual([brush, eraser]);
  expect(shown()).toEqual([]);
  flush();

  expect(shown()).toEqual([brush, eraser]);
  expect(inRoot(createRecentCommands).commands()).toEqual([brush, eraser]);
});
