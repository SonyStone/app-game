import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/*
 * The rules every panel of the editor follows, checked on the panels as they are drawn. A new panel joins `panels`; a
 * rule agreed on for all of them joins the tests below.
 */

/** Every panel of the Photoshop-like board, by the control that opens it. */
const panels: readonly { name: string; look?: 'side' | 'card'; open: (page: Page) => Promise<void>; stays?: true }[] = [
  { name: 'Menu', open: press('ps-menu') },
  { name: 'File', open: press('ps-file') },
  { name: 'Brushes', open: press('ps-brushes') },
  { name: 'Brushes, card', look: 'card', open: press('ps-brushes') },
  // The side panel is there to be drawn beside.
  { name: 'Brushes, side', look: 'side', open: press('ps-brushes'), stays: true },
  { name: 'Brush settings, side', look: 'side', open: press('ps-brush-settings'), stays: true },
  { name: 'Brush settings, card', look: 'card', open: press('ps-brush-settings'), stays: true },
  { name: 'Blend mode', open: press('ps-blend') },
  { name: 'Adjust', open: press('ps-adjust') },
  {
    name: 'Layer properties',
    open: (page) => page.getByRole('button', { name: /^Layer properties for/ }).first().click()
  }
];

for (const { name, look, open, stays } of panels) {
  test(`${name}: ${stays ? 'stays beside the drawing' : 'goes with a tap beside it that paints nothing'}`, async ({ paint }) => {
    const { page } = paint;
    await start(paint, { brushPanel: look });
    const before = await hash(paint);
    await open(page);
    const panel = page.locator(surfaces).last();
    await expect(panel).toBeVisible();
    await expect.poll(() => unevenNumbers(panel)).toEqual([]);

    if (!stays) {
      // Menu's plate covers the middle; its ground beside the plate is the drawing's edge.
      await page.mouse.click(name === 'Menu' ? 20 : 640, 690);
      await expect(page.locator(surfaces)).toHaveCount(0);
      expect(await hash(paint)).toBe(before);
    }

    await paint.assertNoUnexpectedErrors();
  });
}

test('captioned tiles of a column start on one line, and a brush tile keeps a name', async ({ paint }) => {
  const { page } = paint;
  const kinds = [
    'action:options', 'action:transform', 'action:eraser', 'action:lasso', 'action:fill', 'preset:builtin:soft-shader',
    'action:brushes', 'action:local-undo', 'action:brush-editor', 'layer:add'
  ];
  for (const cell of [28, 32, 44]) {
    await start(paint, { cell }, {
      panels: [
        {
          id: 'column', dock: 'left', at: { x: 0, y: 0 },
          parts: kinds.map((kind, row) => ({ id: `c${row}`, kind, cell: { column: 0, row }, span: { columns: 4, rows: 1 } }))
        }
      ]
    });
    const tiles = await page.locator('[data-panel="column"] [data-part] button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const left = button.getBoundingClientRect().left;
        const mark = button.querySelector('svg, canvas')!.getBoundingClientRect();
        const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        if (text) {
          range.selectNodeContents(text);
        }

        return { mark: mark.left + mark.width / 2 - left, text: text ? range.getBoundingClientRect().left - left : undefined };
      })
    );
    expect(tiles).toHaveLength(kinds.length);
    for (const { mark, text } of tiles) {
      expect(Math.abs(mark - cell / 2), `icon at a ${cell} px cell`).toBeLessThanOrEqual(1);
      expect(Math.abs(text! - tiles[0]!.text!), `caption at a ${cell} px cell`).toBeLessThanOrEqual(1.5);
    }
  }
});

/** What lies over the drawing while a panel is open. */
const surfaces =
  'dialog[open], [class*="popup"]:not([class*="popupList"]), [data-brush-panel], [popover]:popover-open:not([role="status"], [aria-hidden="true"])';

/** Texts with a number no one would write, as "416.73306772908364 px". */
function unevenNumbers(panel: Locator) {
  return panel.evaluate((element) => (element.textContent ?? '').match(/\d+\.\d{3,}/g) ?? []);
}

function press(part: string) {
  return (page: Page) => page.locator(`[data-part="${part}"]`).getByRole('button').first().click();
}

/** Opens the editor on `board`, the Photoshop-like one by default, with LEGO's `options`. */
async function start(paint: PaintPage, options: Record<string, unknown>, board?: unknown) {
  await paint.goto('worker');
  await paint.page.evaluate(([options, board]) => {
    localStorage.setItem('paint:workspace.options', JSON.stringify(options));
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: board ? 'custom' : 'photoshop' }));
    if (board) {
      localStorage.setItem('paint:workspace.board', JSON.stringify({ version: 5, board }));
    }
  }, [options, board] as const);
  await paint.goto('worker');
}

async function hash({ page, waitSettled }: PaintPage) {
  await waitSettled();
  return page.evaluate(() => window.__paintDebug!.getDocumentHash());
}
