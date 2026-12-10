// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import type { Intent } from '../../features/commands';
import { createRecentCommands } from './createRecentCommands';

afterEach(() => localStorage.clear());

it('keeps every command run in one event, newest first and without repeats, and remembers them', () => {
  const recent = createRoot(() => createRecentCommands());
  flush();
  const brush: Intent[] = [{ type: 'tool', tool: 'brush' }];
  const eraser: Intent[] = [{ type: 'tool', tool: 'eraser' }];

  recent.remember(brush);
  recent.remember(eraser);
  recent.remember(brush);
  flush();

  expect(recent.commands()).toEqual([brush, eraser]);
  expect(createRoot(() => createRecentCommands()).commands()).toEqual([brush, eraser]);
});
