import type { Locator } from '@playwright/test';
import { expect, test } from './support/fixtures';

test('pen taps tolerate a small slip at a tool edge and still cancel when dragged away', async ({ paint }) => {
  await paint.goto();
  const eraser = paint.page.getByRole('button', { name: 'Eraser', exact: true });
  await penTap(eraser, 3);
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  await penTap(eraser, 24);
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  await penTap(eraser);
  await expect(eraser).toHaveAttribute('aria-pressed', 'false');
});

test('a failed transform leaves the selection bar readable and usable on a tablet', async ({ paint }) => {
  const { page } = paint;
  await page.setViewportSize({ width: 768, height: 1024 });
  await paint.goto();
  paint.expectErrors([{ message: 'The active layer is empty.' }]);
  await penTap(page.getByRole('button', { name: 'Lasso', exact: true }));
  await penTap(page.getByRole('button', { name: 'Transform', exact: true }));

  const alert = page.getByRole('alert');
  const bar = page.getByRole('toolbar', { name: 'Selection actions' });
  await expect(alert).toContainText('The active layer is empty.');
  const bounds = (target: Locator) => target.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left, right, top, bottom, background: getComputedStyle(element).backgroundColor };
  });
  const notice = await bounds(alert);
  const actions = await bounds(bar);
  expect(notice.top).toBeGreaterThan(actions.bottom);
  expect(notice.background).toBe(actions.background);
  const dock = await bounds(page.getByRole('group', { name: 'Right docked panel' }));
  expect(Math.max(notice.right, actions.right)).toBeLessThanOrEqual(dock.left);

  await penTap(bar.getByRole('button', { name: 'Selection tool' }));
  await expect(page.getByRole('menu', { name: 'Selection tool' })).toBeVisible();
  await penTap(page.getByRole('menuitemradio', { name: /Magic wand/ }));
  await penTap(page.getByRole('button', { name: 'Fill', exact: true }));
  const note = page.getByRole('dialog', { name: 'Note' });
  await expect(note).toContainText('Fill paints inside a selection');
  const options = await bounds(page.getByRole('toolbar', { name: 'Wand options' }));
  const guidance = await bounds(note);
  expect(guidance.top).toBeGreaterThan(options.bottom);
  expect(guidance.bottom).toBeLessThan((await bounds(alert)).top);
  expect(guidance.background).toBe(actions.background);

  await penTap(note.getByRole('button', { name: 'Close note' }));
  await expect(note).toBeHidden();
  await penTap(alert.getByRole('button', { name: 'Dismiss' }), 3);
  await expect(alert).toBeHidden();
  await expect(bar).toBeVisible();
});

/** A Chromium pen event sequence starting just inside the button when testing drift past the bottom edge. */
async function penTap(button: Locator, slip?: number) {
  const client = await button.page().context().newCDPSession(button.page());
  try {
    const { x, y, width, height } = (await button.boundingBox())!;
    const down = y + (slip === undefined ? height / 2 : height - 2);
    const up = slip === undefined ? down : y + height + slip;
    const pen = { pointerType: 'pen', x: x + width / 2, button: 'left' } as const;
    await client.send('Input.dispatchMouseEvent', { ...pen, type: 'mouseMoved', y: down });
    await client.send('Input.dispatchMouseEvent', { ...pen, type: 'mousePressed', y: down, buttons: 1, clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { ...pen, type: 'mouseMoved', y: up, buttons: 1 });
    await client.send('Input.dispatchMouseEvent', { ...pen, type: 'mouseReleased', y: up, clickCount: 1 });
  } finally {
    await client.detach();
  }
}
