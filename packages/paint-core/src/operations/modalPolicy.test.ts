import { expect, it } from 'vitest';
import { documentOperations } from './documentOperations';
import {
  canTapHistory, commandModalOperation, interruptionPolicy, modalEditPolicy,
  type ActiveModal, type EditInterrupt, type InterruptPolicy, type ModalOperation
} from './modalPolicy';

type AdmissionCase = [ActiveModal, ModalOperation, 'allow' | 'cancel' | 'refuse'];
const admissions: AdmissionCase[] = [
  ['none', documentOperations.layer, 'allow'],
  ['none', documentOperations.undo, 'allow'],
  ['transform', documentOperations.opacity, 'refuse'],
  ['transform', documentOperations.layer, 'refuse'],
  ['transform', documentOperations.undo, 'cancel'],
  ['transform', commandModalOperation('redo'), 'refuse'],
  ['transform', { modal: 'transform-contact' }, 'allow'],
  ['transform', { modal: 'sample' }, 'allow'],
  ['transform', { modal: 'selection-outline' }, 'allow'],
  ['transform', commandModalOperation('png'), 'allow'],
  ['transform', commandModalOperation('recover'), 'refuse'],
  ['localUndo', documentOperations.layer, 'allow'],
  ['localUndo', documentOperations.undo, 'cancel'],
  ['localUndo', commandModalOperation('redo'), 'allow'],
  ['selectionEdit', documentOperations.undo, 'refuse'],
  ['selectionEdit', documentOperations.opacity, 'refuse'],
  ['selectionEdit', commandModalOperation('selection'), 'allow'],
  ['selectionEdit', commandModalOperation('selection-view'), 'allow'],
  ['selectionEdit', commandModalOperation('png'), 'refuse'],
  ['stroke', documentOperations.undo, 'allow'],
  ['stroke', documentOperations.layer, 'allow'],
  ['stroke', { modal: 'start-preview' }, 'refuse'],
  ['editPreview', documentOperations.layer, 'allow']
];
it.each(admissions.map(([state, { modal }, action]) => [state, modal, action] as const))(
  '%s admits %s with %s', (state, modal, action) => {
    expect(modalEditPolicy({ modal }, new Set([state]))).toMatchObject({ action });
  }
);

it('cancels Local Undo first if both editor overlays are visible', () => {
  expect(modalEditPolicy(documentOperations.undo, new Set(['transform', 'localUndo', 'selectionEdit'])))
    .toMatchObject({ action: 'cancel', modal: 'localUndo' });
});

it.each([
  ['import', true], ['recover', true], ['undo', undefined], ['layer', undefined]
] as const)('handles the selection gesture on %s', (type, cancelSelectionGesture) => {
  expect(modalEditPolicy(commandModalOperation(type), new Set(['none'])))
    .toEqual(cancelSelectionGesture ? { action: 'allow', cancelSelectionGesture } : { action: 'allow' });
});

it.each([
  ['transform', 'undo', false, true],
  ['localUndo', 'undo', false, true],
  ['transform', 'redo', true, false],
  ['selectionEdit', 'undo', true, false],
  ['none', 'undo', false, false],
  ['none', 'redo', true, true]
] as const)('checks touch history in %s for %s with a history step of %s', (state, command, hasStep, expected) => {
  expect(canTapHistory(commandModalOperation(command), new Set([state]), hasStep)).toBe(expected);
});

type BoundaryCase = [ActiveModal, EditInterrupt, InterruptPolicy | undefined];
it.each<BoundaryCase>([
  ['none', 'end', undefined],
  ['stroke', 'layer', 'commit'],
  ['stroke', 'undo', 'rollback'],
  ['stroke', 'redo', 'rollback'],
  ['stroke', 'cancel', 'rollback'],
  ['stroke', 'gpu-loss', 'rollback'],
  ['stroke', 'brush-command', 'block'],
  ['stroke', 'psd', 'commit'],
  ['stroke', 'pick-color', 'commit'],
  ['transform', 'begin', 'block'],
  ['transform', 'edit', 'block'],
  ['transform', 'selection', 'block'],
  ['transform', 'selection-outline', undefined],
  ['transform', 'layer', 'block'],
  ['transform', 'redo', 'block'],
  ['transform', 'undo', 'rollback'],
  ['transform', 'pick-color', undefined],
  ['transform', 'png', undefined],
  ['transform', 'gpu-loss', undefined],
  ['transform', 'replace-drawing', 'rollback'],
  ['editPreview', 'recover', undefined],
  ['editPreview', 'stale-preview', 'rollback'],
  ['localUndo', 'layer', undefined],
  ['localUndo', 'layer-changed', 'rollback'],
  ['localUndo', 'terminate', 'rollback']
])('%s reaches the %s boundary with %s', (state, boundary, effect) => {
  expect(interruptionPolicy(state, boundary, state === 'stroke' ? 'commit' : 'rollback')).toBe(effect);
});
