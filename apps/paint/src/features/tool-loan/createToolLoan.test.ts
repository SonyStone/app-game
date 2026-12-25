// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PaintTool } from '../brush';
import { createToolLoan } from './createToolLoan';

let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('gives the tool back once its control is let go, if something was drawn meanwhile', () => {
  const { loans, state, stage } = setup();
  const loan = loans.borrow()!;
  state.setTool('eraser');
  contact(stage, 'pointerdown');
  contact(stage, 'pointerup');
  contact(stage, 'pointerdown');
  contact(stage, 'pointerup');
  vi.runAllTimers();
  expect(state.tool()).toBe('eraser');
  loan.giveBack();
  flush();
  expect(state.tool()).toBe('brush');

  // Held without drawing, as in a slow tap; and a finger on the canvas moves the view.
  const idle = loans.borrow()!;
  state.setTool('eraser');
  contact(stage, 'pointerdown', 'touch');
  contact(stage, 'pointerup', 'touch');
  contact(document.body, 'pointerdown');
  idle.giveBack();
  flush();
  expect(state.tool()).toBe('eraser');
});

it('waits for the stroke still drawn when its control is let go', () => {
  const { loans, state, stage } = setup();
  const loan = loans.borrow()!;
  state.setTool('eraser');
  contact(stage, 'pointerdown');
  loan.giveBack();
  flush();
  expect(state.tool()).toBe('eraser');
  contact(stage, 'pointerup');
  expect(state.tool()).toBe('eraser');
  vi.runAllTimers();
  flush();
  expect(state.tool()).toBe('brush');
});

it('lasts while the pen stays near where the control was taken away, through several strokes', () => {
  const { loans, state, stage } = setup();
  loans.borrow()!.lose();
  state.setTool('eraser');
  for (let stroke = 0; stroke < 3; stroke++) {
    contact(stage, 'pointermove');
    vi.advanceTimersByTime(5000);
    contact(stage, 'pointerdown');
    contact(stage, 'pointerup');
    // Where the screen senses no hover, every lift is a leave.
    contact(stage, 'pointerout');
    vi.advanceTimersByTime(300);
    expect(state.tool()).toBe('eraser');
  }

  vi.advanceTimersByTime(300);
  flush();
  expect(state.tool()).toBe('brush');
});

it('keeps the tool where the control was taken away and nothing was drawn', () => {
  const { loans, state, stage } = setup();
  loans.borrow()!.lose();
  state.setTool('eraser');
  vi.advanceTimersByTime(3000);
  contact(stage, 'pointerdown');
  contact(stage, 'pointerup');
  contact(stage, 'pointerout');
  vi.runAllTimers();
  flush();
  expect(state.tool()).toBe('eraser');
});

it('puts back the preset and the clear color, and starts only one loan, with a contact that draws', () => {
  const { loans, state, stage } = setup();
  expect(loans.borrow(contact(document.body, 'pointerdown'))).toBeUndefined();
  const loan = loans.borrow(contact(stage, 'pointerdown'))!;
  expect(loans.borrow()).toBeUndefined();
  state.setPreset('ink');
  state.setClear(true);
  contact(stage, 'pointerup');
  loan.giveBack();
  flush();
  expect([state.tool(), state.preset(), state.clear()]).toEqual(['brush', 'pencil', false]);
  expect(loans.borrow()).toBeDefined();
});

it('leaves a tool or brush chosen after the first stroke, while the control is still held', () => {
  const { loans, state, stage } = setup();
  const loan = loans.borrow()!;
  state.setTool('eraser');
  contact(stage, 'pointerdown');
  contact(stage, 'pointerup');
  state.setTool('lasso');
  loan.giveBack();
  flush();
  expect(state.tool()).toBe('lasso');
});

it('keeps the tool of an edit left open, such as a polygon selection', () => {
  const { loans, state, stage } = setup({ unfinished: true });
  const loan = loans.borrow()!;
  state.setTool('lasso');
  contact(stage, 'pointerdown');
  contact(stage, 'pointerup');
  loan.giveBack();
  flush();
  expect(state.tool()).toBe('lasso');
});

function setup({ unfinished = false } = {}) {
  const stage = document.createElement('div');
  document.body.append(stage);
  return createRoot((stop) => {
    dispose = stop;
    const [tool, setTool] = createSignal<PaintTool>('brush');
    const [preset, setPreset] = createSignal('pencil');
    const [clear, setClear] = createSignal(false);
    const run: Record<string, (params: never) => void> = {
      'tool.choose': (params: { tool: PaintTool }) => setTool(params.tool),
      'brush.selectPreset': (params: { id: string }) => setPreset(params.id),
      'color.setClear': (params: { on: boolean }) => setClear(params.on)
    };
    const loans = createToolLoan({
      stage: () => stage,
      tool,
      preset,
      paintsClear: clear,
      unfinished: () => unfinished,
      dispatch: (operator, params) => run[operator]!(params as never)
    });
    /** A choice made in an event of its own. */
    const settled =
      <Value>(set: (value: Value) => void) =>
      (value: Value) => {
        set(value);
        flush();
      };
    const state = {
      tool,
      preset,
      clear,
      setTool: settled<PaintTool>(setTool),
      setPreset: settled<string>(setPreset),
      setClear: settled<boolean>(setClear)
    };
    return { loans, stage, state };
  });
}

function contact(target: Element, type: string, pointerType = 'pen') {
  const event = new MouseEvent(type, { bubbles: true }) as unknown as PointerEvent;
  Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: pointerType } });
  target.dispatchEvent(event);
  return event;
}
