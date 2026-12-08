import type { Page } from '@playwright/test';

/** Adds a Reveal All mask through the desktop Layers strip and leaves it selected for painting. */
export async function addLegoMask(page: Page, name: string) {
  await page.getByRole('button', { name: `Layer properties for ${name}` }).click();
  await page.getByRole('button', { name: 'Add mask', exact: true }).click();
  await page.keyboard.press('Escape');
}

/** Selects the mask's Hide brush from the strip's mask controls. */
export async function hideWithMaskBrush(page: Page) {
  await page
    .getByRole('toolbar', { name: 'Mask controls' })
    .getByRole('button', { name: /switch to Hide|^Hide$/ })
    .click();
}
