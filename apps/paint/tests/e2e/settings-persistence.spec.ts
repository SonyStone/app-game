import { settingsKeys, settingsStorageName, settingsVersionKey } from '../../src/shared/settings/settingsStore';
import { expect, test } from './support/fixtures';

test('applies legacy board and preferences, then remembers an edited preference across reloads', async ({ paint }) => {
  const { page } = paint;
  const board = JSON.stringify({
    version: 5,
    board: {
      panels: [
        {
          id: 'saved-panel',
          at: { x: 0.12, y: 0.2 },
          parts: [
            {
              id: 'saved-quickshape',
              kind: 'action:quickshape',
              cell: { column: 0, row: 0 },
              span: { columns: 4, rows: 1 }
            }
          ]
        }
      ]
    }
  });
  const choice = '{"version":1,"active":"custom"}';
  const preference = '{"enabled":false,"delay":870}';
  const legacy = { 'paint.lego': board, 'paint.lego.workspaces': choice, 'paint.quickShape': preference };

  await page.addInitScript((entries) => {
    if (sessionStorage.getItem('settings-test-seeded') === null) {
      for (const [key, value] of Object.entries(entries)) {
        localStorage.setItem(key, value);
      }
      sessionStorage.setItem('settings-test-seeded', '1');
    }
  }, legacy);

  await paint.goto();
  const quickShape = page.locator('[data-part="saved-quickshape"]').getByRole('button', { name: 'QuickShape' });
  await expect(quickShape).toBeVisible();
  await expect(quickShape).toHaveAttribute('aria-pressed', 'false');
  const names = {
    board: settingsStorageName(settingsKeys.workspace.board),
    choice: settingsStorageName(settingsKeys.workspace.choice),
    preference: settingsStorageName(settingsKeys.prefs.quickShape),
    version: settingsVersionKey
  };
  const readStorage = () =>
    page.evaluate(({ names, legacyNames }) => ({
      board: localStorage.getItem(names.board),
      choice: localStorage.getItem(names.choice),
      preference: localStorage.getItem(names.preference),
      version: localStorage.getItem(names.version),
      legacy: legacyNames.filter((name) => localStorage.getItem(name) !== null)
    }), { names, legacyNames: Object.keys(legacy) });

  expect(await readStorage()).toEqual({ board, choice, preference, version: '1', legacy: [] });
  await quickShape.click();
  await expect(quickShape).toHaveAttribute('aria-pressed', 'true');
  await paint.waitSettled();
  await page.reload();
  await paint.waitSettled();

  await expect(quickShape).toHaveAttribute('aria-pressed', 'true');
  expect(await readStorage()).toEqual({
    board,
    choice,
    preference: '{"enabled":true,"delay":870}',
    version: '1',
    legacy: []
  });
});
