import { expect, test } from './support/fixtures';

test('a changed slider marks the preset’s value, and a tap at the mark or in the keypad returns to it', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await page.mouse.click(560, 360, { button: 'right' });
  const slider = page.locator('[data-part="pen-size"]').getByRole('slider');
  const mark = slider.locator('[data-saved-mark]');
  await expect(slider).toHaveAttribute('aria-valuenow', '32');
  await expect(mark).toHaveCount(0);

  const box = (await slider.boundingBox())!;
  const slideTo = async (fraction: number) => {
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  };
  await slideTo(0.2);
  await expect(slider).not.toHaveAttribute('aria-valuenow', '32');
  const at = (await mark.boundingBox())!;
  // A pen's slip beside the mark still means it.
  await page.mouse.click(at.x + 6, at.y + at.height / 2);
  await expect(slider).toHaveAttribute('aria-valuenow', '32');
  await expect(mark).toHaveCount(0);

  await slideTo(0.7);
  const chip = (await slider.locator('[data-value-chip]').boundingBox())!;
  await page.mouse.click(chip.x + chip.width / 2, chip.y + chip.height / 2);
  await page.getByRole('button', { name: "Back to the preset's 32" }).click();
  await expect(slider).toHaveAttribute('aria-valuenow', '32');
});
