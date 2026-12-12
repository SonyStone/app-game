import { expect, test } from './support/fixtures';

/** Exercises the editor's pointer listeners, worker and GPU fence with a synthetic pen on the page clock. */
test('reports latency for fresh pen input through the editor', async ({ paint }, testInfo) => {
  const { page } = paint;
  await page.goto('/?performance');
  await paint.waitSettled();
  await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label^="Drawing canvas"]')!;
    const rect = canvas.getBoundingClientRect();
    window.paintPerformance!.reset();
    for (let step = 0; step <= 60; step++) {
      await new Promise(requestAnimationFrame);
      const type = step === 0 ? 'pointerdown' : step === 60 ? 'pointerup' : 'pointermove';
      const pen = {
        pointerId: 42, pointerType: 'pen', isPrimary: true, bubbles: true,
        buttons: step === 60 ? 0 : 1, pressure: step === 60 ? 0 : 0.7,
        clientX: rect.left + rect.width * (0.25 + step / 120),
        clientY: rect.top + rect.height / 2 + Math.sin(step / 5) * 40
      };
      if (type === 'pointermove' && 'onpointerrawupdate' in window) {
        canvas.dispatchEvent(new PointerEvent('pointerrawupdate', pen));
      }

      canvas.dispatchEvent(new PointerEvent(type, pen));
    }
  });
  await paint.waitSettled();
  await expect.poll(() => page.evaluate(() => window.paintPerformance!.report().monitors[0]?.processedInputAgeMs)).toBeTruthy();
  const report = await page.evaluate(() => window.paintPerformance!.report({ samples: true }).monitors[0]!);
  expect(report.oldestInputAgeMs?.p95).toBeGreaterThanOrEqual(0);
  expect(report.samples!.filter(sample => sample.processedInputAgeMs !== undefined).length).toBeGreaterThan(1);
  await testInfo.attach('pen-latency', { body: JSON.stringify(report), contentType: 'application/json' });
});
