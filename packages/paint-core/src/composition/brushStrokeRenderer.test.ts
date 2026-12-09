import { expect, it } from 'vitest';
import { brushStrokeRenderer } from './brushStrokeRenderer';
import type { BrushStrokeRenderer, PaintRenderer } from './contracts';

/** A renderer whose methods live on the prototype and read private state, so a detached call throws. */
class ClassRenderer {
  readonly supportsPaintRound = true;
  #state = ['idle'];
  readonly calls: string[] = [];

  begin() {
    this.calls.push(`begin:${this.#state[0]}`);
    return true;
  }
  paint() {
    this.calls.push(`paint:${this.#state[0]}`);
  }
  preview() {
    this.calls.push(`preview:${this.#state[0]}`);
  }
  async finish() {
    this.calls.push(`finish:${this.#state[0]}`);
    return [];
  }
  cancel() {
    this.calls.push(`cancel:${this.#state[0]}`);
  }
  async readCommittedPixel() {
    return this.#state.length;
  }
  async mixerCommand(): Promise<number> {
    return this.#state.length;
  }
  loadMixerFromCanvas() {
    return this.#state.length;
  }
  reset() {}
  destroy() {}
}

it('forwards every method through its owner, so a class-based renderer keeps its private state', async () => {
  const owner = new ClassRenderer();
  const renderer = brushStrokeRenderer(owner as unknown as BrushStrokeRenderer);
  renderer.begin({} as never, {} as never);
  renderer.paint([]);
  renderer.preview([]);
  await renderer.finish();
  renderer.cancel();
  await expect(renderer.readCommittedPixel({} as never, {} as never)).resolves.toBe(1);
  const mixerCommand = renderer.mixerCommand as () => Promise<number>;
  await expect(mixerCommand()).resolves.toBe(1);
  expect(renderer.supportsPaintRound).toBe(true);
  expect(owner.calls).toEqual(['begin:idle', 'paint:idle', 'preview:idle', 'finish:idle', 'cancel:idle']);
});

it('narrows a renderer to the stroke operations', () => {
  const renderer = brushStrokeRenderer(new ClassRenderer() as unknown as PaintRenderer);
  expect(Object.keys(renderer).sort()).toEqual(
    [
      'begin',
      'cancel',
      'finish',
      'loadMixerFromCanvas',
      'mixerCommand',
      'paint',
      'preview',
      'readCommittedPixel',
      'supportsPaintRound'
    ].sort()
  );
});
