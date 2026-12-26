import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/*
 * The rules every panel of the editor follows, checked on the panels as they are drawn. A new panel joins `panels`; a
 * rule agreed on for all of them joins the tests below.
 */

/** Every panel of the Photoshop-like board, by the control that opens it. */
const panels: readonly { name: string; open: (page: Page) => Promise<void>; stays?: true }[] = [
  { name: 'Menu', open: press('ps-menu') },
  { name: 'Menu, File', open: menu('File') },
  { name: 'Menu, Workspaces', open: menu('Workspaces') },
  { name: 'Add parts', open: menu('Add parts') },
  { name: 'File', open: press('ps-file') },
  { name: 'Brushes', open: press('ps-brushes') },
  // The settings are there to be drawn beside.
  { name: 'Brush settings', open: press('ps-brush-settings'), stays: true },
  { name: 'Blend mode', open: press('ps-blend') },
  { name: 'Adjust', open: press('ps-adjust') },
  { name: 'Adjust, Curves', open: async (page) => { await press('ps-adjust')(page); await inPanel(page, 'Curves'); } },
  { name: 'Layer properties', open: layer() },
  { name: 'Layer properties, Blend mode', open: layer('Open blend modes') },
  { name: 'Layer properties, Mask', open: layer('Add mask', 'Open mask settings') },
  { name: 'Layer properties, Effects', open: layer('Effects') },
  { name: 'Layer properties, an effect', open: layer('Effects', '+ Drop Shadow') }
];

for (const { name, open, stays } of panels) {
  test(`${name}: looks as every panel does and ${stays ? 'stays beside the drawing' : 'goes with a tap beside it that paints nothing'}`, async ({ paint }) => {
    const { page } = paint;
    await start(paint, {});
    await open(page);
    const panel = opened(page);
    await expect(panel).toBeVisible();
    const before = await hash(paint);
    await expect.poll(() => looks(panel)).toEqual({
      names: 'at 15px/700',
      close: 'in the corner',
      type: [],
      low: [],
      loud: [],
      shade: 'none',
      uneven: []
    });

    if (!stays) {
      // The box of parts takes the middle of so low a window.
      await page.mouse.click(name === 'Add parts' ? 90 : 860, 690);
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

/**
 * What of a panel breaks the rules of all of them: a name in its header, at one size, and Close in the corner; three
 * sizes of type; nothing to press lower than a pen hits; the full accent for nothing but the button that ends the work,
 * while what is chosen has the soft one; no shade over the drawing; and no number no one would write, as
 * "416.73306772908364 px". The parts of the board shown inside keep the board's own measures.
 */
function looks(panel: Locator) {
  return panel.evaluate((element) => {
    const own = [...element.querySelectorAll<HTMLElement>('*')].filter((each) => {
      // A popup is itself drawn by the part that opened it.
      const part = each.closest('[data-part-kind], [data-kit], [data-size], svg, canvas');
      return each.checkVisibility() && (!part || part.querySelector('[data-panel-header]') !== null);
    });
    const style = (each: Element) => getComputedStyle(each);
    const label = (each: HTMLElement) => (each.getAttribute('aria-label') ?? each.textContent ?? '').trim().slice(0, 24);
    const headers = own.filter((each) => each.matches('[data-panel-header]'));
    const names = headers.map((header) => header.querySelector('h2')).filter((heading) => heading !== null);
    const closes = headers.flatMap((header) => [...header.querySelectorAll('[aria-label="Close"]')]);
    // The plate is what the headers lie on: the dialog and the card around it draw nothing.
    const right = Math.max(...headers.map((header) => header.getBoundingClientRect().right));
    const top = Math.min(...headers.map((header) => header.getBoundingClientRect().top));
    const corner = closes.length === 1 && closes[0]!.getBoundingClientRect();
    const written = own.filter((each) => [...each.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim()));
    const pressed = own.filter((each) => each.matches('button, input:not([type="checkbox"], [type="file"]), [role="slider"]'));
    const accent = style(element).getPropertyValue('--lego-accent').trim();
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.background = accent;
    const full = style(probe).backgroundColor;
    probe.remove();
    return {
      names: names.length > 0 && names.every((heading) => `${style(heading).fontSize}/${style(heading).fontWeight}` === '15px/700')
        ? 'at 15px/700'
        : names.map((heading) => `${label(heading)} ${style(heading).fontSize}/${style(heading).fontWeight}`),
      close: corner && Math.abs(right - corner.right - 6) <= 1 && Math.abs(corner.top - top - 6) <= 1
        ? 'in the corner'
        : JSON.stringify([closes.length, corner && [right - corner.right, corner.top - top]]),
      type: [...new Set(written.map((each) => style(each).fontSize))].filter((size) => !['15px', '13px', '11px'].includes(size)),
      low: pressed.filter((each) => (each.closest('label') ?? each).getBoundingClientRect().height < 35.5).map(label),
      loud: own
        .filter((each) => each.matches('button, [role]') && style(each).backgroundColor === full)
        .map(label)
        .filter((text) => text !== 'Done'),
      shade: element.matches('dialog') && (style(element).backgroundColor !== 'rgba(0, 0, 0, 0)' || style(element).backdropFilter !== 'none')
        ? 'over the drawing'
        : 'none',
      uneven: (element.textContent ?? '').match(/\d+\.\d{3,}/g) ?? []
    };
  });
}

/** Opens the Menu and goes to its section `name`. */
function menu(name: string) {
  return async (page: Page) => {
    await press('ps-menu')(page);
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name }).click();
  };
}

/** Opens the active layer's properties and presses `names` in them, one after another. */
function layer(...names: string[]) {
  return async (page: Page) => {
    await page.getByRole('button', { name: /^Layer properties for/ }).first().click();
    for (const name of names) {
      await inPanel(page, name);
    }
  };
}

/** The panel opened last. */
function opened(page: Page) {
  return page.locator(surfaces).filter({ has: page.locator('[data-panel-header]') }).last();
}

/** Presses `name` in the panel opened last. */
async function inPanel(page: Page, name: string) {
  await opened(page).getByRole('button', { name, exact: true }).click();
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
