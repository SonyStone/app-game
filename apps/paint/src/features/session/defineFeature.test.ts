// @vitest-environment jsdom
import { createRoot, getOwner, onCleanup } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { assembleFeatures, defineFeature } from './defineFeature';

const trace = defineFeature({
  id: 'trace',
  requires: [],
  provides: ['trace'],
  init: () => ({ trace: undefined })
});
const consumer = defineFeature({
  id: 'debug',
  requires: ['trace'],
  provides: [],
  init: () => {}
});

it('rejects duplicate providers before initializing even the first feature', () => {
  const init = vi.fn(() => ({ trace: undefined }));
  const other = defineFeature({ id: 'other', provides: ['trace'], requires: [], init });
  expect(() => assembleFeatures([other, trace])).toThrow(
    'Feature "trace" provides "trace", already provided by "other"'
  );
  expect(init).not.toHaveBeenCalled();
});

it('names the feature and its absent requirement', () => {
  expect(() => assembleFeatures([consumer])).toThrow('Feature "debug" requires "trace" before it has been provided');
});

it('rejects a requirement provided later in the recipe', () => {
  expect(() => assembleFeatures([consumer, trace])).toThrow(
    'Feature "debug" requires "trace" before it has been provided'
  );
});

it('passes only declared keys and runs each initializer under the session owner', () => {
  const cleanup = vi.fn();
  const dispose = createRoot((stop) => {
    const owner = getOwner();
    const observe = defineFeature({
      id: 'observe',
      provides: [],
      requires: ['trace'],
      init(inputs) {
        expect(getOwner()).toBe(owner);
        expect(Object.keys(inputs)).toEqual(['trace']);
        // @ts-expect-error Only trace is a declared input.
        expect(inputs.options).toBeUndefined();
        onCleanup(cleanup);
      }
    });
    const host = defineFeature({ id: 'host', provides: ['options'], requires: [], init: () => ({ options: {} }) });
    expect(assembleFeatures([host, trace, observe])).toEqual({ options: {}, trace: undefined });
    return stop;
  });
  dispose();
  expect(cleanup).toHaveBeenCalledOnce();
});
