import { createPrng } from '@app-game/paint-core/testing/fuzz';
import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';

/** PAINT_MONKEY_SEEDS, separated by commas, and PAINT_MONKEY_STEPS search further than the suite does. */
const seeds = process.env.PAINT_MONKEY_SEEDS?.split(',').map(Number) ?? [3, 24];
const steps = Number(process.env.PAINT_MONKEY_STEPS ?? 120);

/** Keys the studio binds, those that undo and close more often. */
const keys = [
  ...['b', 'e', 'l', 'g', 'w', 'x', 'c', 'q', 'm', ',', '.', '/', '[', ']', 'Enter', 'Tab', 'Delete'],
  ...['Escape', 'Escape', 'ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+t'],
  ...['ControlOrMeta+a', 'ControlOrMeta+d', 'ControlOrMeta+j', 'ControlOrMeta+c', 'ControlOrMeta+v', 'ControlOrMeta+Shift+i']
];

/** Controls that leave the page, wait for a file or throw the layout away. */
const avoided =
  /Import|Open drawing|Place image|Save drawing|Export|Reset layout|Reset all|Restart|Take over|Install|Record|worker|Full screen/i;

for (const seed of seeds) {
  test(`random presses, keys and strokes break nothing (seed=${seed})`, async ({ paint }) => {
    test.setTimeout(180_000);
    const { page } = paint;
    await page.addInitScript((active) => {
      if (!localStorage.getItem('paint:workspace.choice')) {
        localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active }));
      }
    }, seed % 2 ? 'procreate' : 'photoshop');
    await paint.goto();
    const rng = createPrng(seed);
    const taken: string[] = [];
    const place = () => ({ x: rng.int(60, 1040), y: rng.int(60, 660) });
    const stroke = async () => {
      const [from, to] = [place(), place()];
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: rng.int(1, 8) });
      await page.mouse.up();
      return `${from.x},${from.y} to ${to.x},${to.y}`;
    };

    for (let step = 0; step < steps; step += 1) {
      const roll = rng.float(0, 1);
      if (roll < 0.5) {
        const controls = (await reachableControls(page)).filter(({ name }) => !avoided.test(name));
        if (controls.length) {
          const control = rng.pick(controls);
          const drags = control.role === 'slider' || rng.bool(0.15);
          taken.push(`${drags ? 'drag' : 'press'} ${control.role} "${control.name}"`);
          await page.mouse.move(control.x, control.y);
          await page.mouse.down();
          if (drags) {
            await page.mouse.move(control.x + rng.int(-60, 60), control.y + rng.int(-10, 10), { steps: 3 });
          }

          await page.mouse.up();
        }
      } else if (roll < 0.7) {
        taken.push(`stroke ${await stroke()}`);
      } else if (roll < 0.78) {
        const at = place();
        taken.push(`menu ${at.x},${at.y}`);
        await page.mouse.click(at.x, at.y, { button: 'right' });
      } else if (roll < 0.83) {
        const key = rng.pick(['e', 'l', 'c', 'b', 'g']);
        await page.keyboard.down(key);
        taken.push(`hold ${key}, stroke ${await stroke()}`);
        await page.keyboard.up(key);
      } else {
        const key = rng.pick(keys);
        taken.push(`key ${key}`);
        await page.keyboard.press(key);
      }

      // A part or a dialog that failed says so in its place.
      const failed = await page.locator('[aria-label$="failed"]').count();
      const trouble = [...paint.pageErrors, ...paint.consoleErrors.filter((message) => !message.includes('[EFFECT_'))];
      expect([failed, trouble], `after ${taken.slice(-12).join('; ')}`).toEqual([0, []]);
    }

    // Undone to the start and made again, the drawing is the same.
    const { before, after, undone } = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      for (let open = 0; open < 4; open += 1) {
        await debug.dispatch('session.cancel');
      }

      // What an edit refused was told to the user, and is not of interest here.
      await debug.waitSettled({ persisted: false }).catch(() => {});
      const { activeId, activeTarget } = debug.getState();
      const before = await debug.getDocumentHash();
      let undone = 0;
      while (debug.getState().canUndo) {
        await debug.dispatch('history.undo');
        undone += 1;
      }

      for (let step = 0; step < undone; step += 1) {
        await debug.dispatch('history.redo');
      }

      // Choosing a layer is no undo step, yet the hash covers it.
      await debug.dispatch('layer.select', { id: activeId, target: activeTarget === 'mask' ? 'mask' : 'pixels' });
      return { before, after: await debug.getDocumentHash(), undone };
    });
    expect(undone).toBeGreaterThan(0);
    expect(after).toBe(before);
    // Notices of refused edits stay in the trace; everything else was checked at each step.
    paint.expectErrors((await page.evaluate(() => window.__paintDebug!.getTrace().errors)).map(({ message }) => ({ message })));
    paint.consoleErrors.length = 0;
  });
}

/** The controls a press would reach now: in the topmost dialog, on the screen and covered by nothing. */
function reachableControls(page: Page) {
  return page.evaluate(() => {
    const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document;
    return [...top.querySelectorAll('button, input, [role="option"], [role="menuitem"], [role="slider"]')].flatMap((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      const [x, y] = [left + width / 2, top + height / 2];
      const hit = width > 4 && height > 4 ? document.elementFromPoint(x, y) : null;
      return hit && element.contains(hit)
        ? [{
            x, y,
            name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 40) ?? '',
            role: element.getAttribute('role') ?? element.tagName.toLowerCase()
          }]
        : [];
    });
  });
}
