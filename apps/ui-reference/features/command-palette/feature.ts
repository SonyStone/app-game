import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Command palette',
  summary: 'Search actions by name, choose a ranked result with arrow keys, and press Enter to run it.',
  aliases: [
    { name: 'Command palette (VS Code)', where: 'Visual Studio Code' },
    { name: 'Cmd+K menu', where: 'Web apps' },
    { name: 'Quick open', where: 'Editors, often file search' },
    { name: 'Spotlight-style launcher', where: 'Desktop launchers' },
    { name: 'Omnibar', where: 'Combined navigation and command search' },
    { name: 'Type-ahead', where: 'Paint shortcut context strip variant' }
  ],
  misnomers: [
    'search box for actions',
    'popup where you type what to do',
    'keyboard menu',
    'поиск команд',
    'меню по контрол к',
    'окно куда пишешь действие'
  ],
  tags: [
    'overlay',
    'menu',
    'workspace',
    'gesture:tap',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'motion:fade',
    'origin:paint'
  ],
  parts: [
    { part: 'app', name: 'Editor surface', role: 'Scopes keyboard commands to this editor.' },
    { part: 'trigger', name: 'Launcher', role: 'Opens the palette with a click, tap or keyboard activation.' },
    { part: 'scrim', name: 'Scrim', role: 'Dims the editor; pressing outside dismisses.' },
    { part: 'palette', name: 'Palette', role: 'Contains command search and matching actions.' },
    { part: 'query', name: 'Query', role: 'Filters the list as text changes.' },
    { part: 'results', name: 'Ranked results', role: 'Orders matching commands with the best match first.' },
    { part: 'result', name: 'Result row', role: 'The selected row is what Enter runs.' },
    { part: 'match', name: 'Match highlight', role: 'Bold underlined letters explain a title match.' },
    {
      part: 'status',
      name: 'Execution feedback',
      role: 'Announces the command that ran on the feature page; hidden in previews.'
    }
  ],
  motion: [
    {
      part: 'palette',
      when: 'open',
      property: 'opacity, transform',
      change: '0 to 1 opacity; translateY(-4px) to 0',
      durationMs: 120,
      easing: 'easeOut'
    }
  ],
  pitfalls: [
    {
      rule: 'Reset selection when the query or catalog changes.',
      why: 'An old row index could execute an unrelated action after filtering.'
    },
    {
      rule: 'Use the ranker’s actual match positions for highlights.',
      why: 'Substring and subsequence matching differ; keyword-only matches have no highlighted title letters.'
    },
    { rule: 'Ignore composition key events.', why: 'Enter must finish IME input before it can execute a command.' },
    {
      rule: 'Scope shortcuts to the active app.',
      why: 'Independent previews must not all open when one receives Cmd+K.'
    },
    {
      rule: 'Define what Escape means for each variant.',
      why: 'A regular palette dismisses; Paint’s type-ahead strip restores the state captured before its first shortcut.'
    }
  ],
  related: [
    { slug: 'side-menu', relation: 'Lists persistent navigation and commands without a search query.' },
    { slug: 'marking-menu', relation: 'Chooses commands by direction rather than typed names.' }
  ],
  sources: [{ label: 'Paint command search and shortcut context strip', href: '/paint', author: 'this workspace' }],
  implementations: [
    { label: 'Headless palette used here', path: 'apps/ui-reference/features/command-palette/createCommandPalette.ts' },
    { label: 'Extracted fuzzy ranker and match offsets', path: 'apps/ui-reference/features/command-palette/fuzzy.ts' },
    { label: 'Original fuzzy ranking', path: 'apps/paint-lab/src/features/commands/fuzzy.ts' },
    { label: 'Contextual command catalog', path: 'apps/paint-lab/src/features/commands/catalog.ts' },
    { label: 'Command parser', path: 'apps/paint-lab/src/features/commands/commands.ts' },
    { label: 'Shortcut contexts', path: 'apps/paint-lab/src/features/commands/keyContexts.ts' },
    { label: 'Type-ahead state and rollback', path: 'apps/paint-lab/src/features/commands/createTypeAhead.ts' },
    { label: 'Type-ahead strip view', path: 'apps/paint-lab/src/features/commands/TypeAhead.tsx' },
    { label: 'Full command palette view', path: 'apps/paint-lab/src/variants/command/CommandPalette.tsx' }
  ],
  story: async (play) => {
    await play.frame('The editor exposes commands through a launcher button.');
    await play.click('trigger');
    await play.wait(180);
    await play.frame('Opening shows every command, with the first selected.');
    await play.click('query');
    await play.type('lay');
    await play.wait(150);
    await play.frame('The query lay ranks layer commands and highlights the matched letters.');
    await play.moveTo('query');
    await play.press('ArrowDown');
    await play.frame('Arrow Down chooses the next matching action.');
    await play.press('Enter');
    await play.wait(180);
    await play.frame('Enter runs the selected action, closes the palette.');
    await play.click('trigger');
    await play.moveTo('query');
    await play.press('Escape');
    await play.frame('Escape dismisses a fresh palette without running another command.');
  }
});
