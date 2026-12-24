/* global localStorage */

/**
 * The steps every LEGO browser check takes through the editor's current UI: waiting for the board, entering and
 * leaving layout editing, opening Parts and Options, and seeding a board the editor shows.
 */

/** A one-part panel with the Options part, the way into layout editing on a board that has no other. */
export const optionsPanel = {
  id: 'test-options',
  at: { x: 0.005, y: 0.94 },
  parts: [{ id: 'test-options', kind: 'action:options', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
};

/** Waits until the board shows a part. */
export async function waitForBoard(tab, timeout = 60000) {
  await tab.locator('[data-part]').first().waitFor({ timeout });
}

/**
 * Enters layout editing as a user does: Options, then Edit layout in Parts and Options (at once where that is open
 * already); on a board without the Options part, File, then Edit layout in its menu.
 */
export async function enterEdit(tab) {
  const dialog = tab.getByRole('dialog', { name: 'Parts and Options' });
  const options = tab.locator('[data-mode="live"][data-part-kind="action:options"] button');
  if (await dialog.count()) {
    await dialog.getByRole('button', { name: 'Interface', exact: true }).click();
    await dialog.getByRole('button', { name: 'Edit layout', exact: true }).click();
  } else if (await options.count()) {
    await options.first().click();
    await tab
      .getByRole('dialog', { name: 'Parts and Options' })
      .getByRole('button', { name: 'Edit layout', exact: true })
      .click();
  } else {
    await tab.locator('[data-mode="live"][data-part-kind="action:file"] button').first().click();
    await tab.getByRole('button', { name: 'Edit layout', exact: true }).click();
  }

  await editBar(tab).waitFor();
}

/**
 * Selects part `id` while editing. The edit surface lies over the parts and takes every press, so the pointer goes to
 * the part's place without expecting to hit its element.
 */
export async function selectPart(tab, id) {
  await tab.locator(`[data-part="${id}"]`).click({ force: true });
}

/** The floating Edit bar shown while editing. */
export function editBar(tab) {
  return tab.locator('[aria-label="Edit layout"]');
}

/** Leaves layout editing with the Edit bar's Done. */
export async function exitEdit(tab) {
  await editBar(tab).getByRole('button', { name: 'Done', exact: true }).click();
  await editBar(tab).waitFor({ state: 'detached' });
}

/** Opens Parts and Options from the Edit bar while editing, and returns the dialog. */
export async function openParts(tab) {
  await editBar(tab).getByRole('button', { name: 'Parts', exact: true }).click();
  const dialog = tab.getByRole('dialog', { name: 'Parts and Options' });
  await dialog.waitFor();
  return dialog;
}

/**
 * Stores `panels` (and `kits`) at storage `version` as the Custom workspace's board and makes Custom the active
 * workspace, the Photoshop-like one being shown first otherwise. Runs in the page.
 */
export async function storeBoard(tab, version, panels, kits) {
  await tab.evaluate(
    ({ version, panels, kits }) => {
      localStorage.setItem('paint:workspace.board', JSON.stringify({ version, board: { panels } }));
      localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'custom' }));
      if (kits) {
        localStorage.setItem('paint:workspace.kits', JSON.stringify({ version, kits }));
      }
    },
    { version, panels, kits }
  );
}

/**
 * Finds the catalog tile titled `title` in Parts and Options (`dialog`) through its search, ready to drag; a kit's
 * title is "Kit: " and its name, which is what the search matches.
 */
export async function catalogTile(dialog, title) {
  await dialog.getByRole('searchbox', { name: 'Search parts' }).fill(title.replace(/^Kit: /, ''));
  const tile = dialog.locator(`[title="${title}"]`).first();
  await tile.scrollIntoViewIfNeeded();
  return tile;
}

/** Makes the Custom workspace, whose board is `workspace.board`, the one shown. Runs in the page. */
export const showCustomBoard = () =>
  localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'custom' }));
