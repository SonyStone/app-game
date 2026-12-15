import { defineFeature } from '../../src/feature';

/** The dark folder, second from the back at the start; the story follows it through the deck. */
const dark = { part: 'tab', nth: 1 } as const;

export default defineFeature({
  title: 'Folder tab stack',
  summary:
    'A deck of folders whose staggered tabs all peek out above one another; a press on a tab sends every folder in front of it down and round to the back, and dragging the tabs up gathers the deck into one row of browser-like tabs.',
  aliases: [
    { name: 'Folder tabs' },
    { name: 'Stacked folder tabs' },
    { name: 'Card stack', where: 'this workspace, @app-game/card-stack' },
    { name: 'Stacked cards' },
    { name: 'Card deck' },
    { name: 'Tab stack' },
    { name: 'Index tabs', where: 'office stationery, the card index it imitates' },
    { name: 'Wallet stack', where: 'Apple Wallet, a similar deck of passes without tabs' }
  ],
  misnomers: [
    'folders with tabs behind each other',
    'tabs like a filing cabinet',
    'stack of cards with labels sticking out on top',
    'click a tab and the cards in front fall down and come back behind',
    'cards that cycle to the back',
    'folder stack that turns into browser tabs',
    'папки с вкладками стопкой',
    'карточки друг за другом, нажимаешь на вкладку и передние уезжают вниз назад',
    'как картотека с язычками',
    'вкладки лесенкой, потянешь вверх и они собираются в ряд как в браузере'
  ],
  tags: [
    'tabs',
    'container',
    'motion:shuffle',
    'motion:stagger',
    'gesture:tap',
    'gesture:drag',
    'gesture:sort',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard',
    'origin:x'
  ],
  parts: [
    {
      part: 'deck',
      name: 'Deck',
      role: 'The screen the folders fill, an inline-size container. Its width sets the scale: tab sizes, rows and spacing are in percent of it (`cqw`), so the composition keeps its proportions on any screen.',
      phrase: 'the whole stack of folders'
    },
    {
      part: 'folder',
      name: 'Folder',
      role: 'One wrapper holding a tab and its sheet in two grid rows. The wrapper alone moves up and down and carries the depth, so the tab and its sheet cannot drift apart. Each folder rests one row below the one behind it: rows come from the video for the first folders, and a tab that would overlap the tab behind it is pushed down a full tab height.',
      phrase: 'one card of the stack'
    },
    {
      part: 'tab',
      name: 'Tab',
      role: 'The handle: a fixed-size shape with a rounded corner and a slanted shoulder. It moves only sideways inside its folder. Gathered, the tabs stand in one horizontal row, the rail, overlapping only at their shoulders; the rail scrolls sideways when it is wider than the screen.',
      phrase: 'the label sticking out on top'
    },
    {
      part: 'number',
      name: 'Tab number',
      role: 'The folder’s number in a round badge at the start of the tab; the design numbers the folders 01, 02… in item order.'
    },
    {
      part: 'label',
      name: 'Tab label',
      role: 'The folder’s name after its number; a text bar in the wireframe.'
    },
    {
      part: 'sheet',
      name: 'Sheet',
      role: 'The folder’s content, full width, down to the bottom of the screen. Every sheet stays mounted with its state; only the open folder’s is interactive.',
      phrase: 'the page of the open folder'
    }
  ],
  motion: [
    {
      part: 'folder',
      when: 'select: exit',
      property: 'transform: translateY',
      change:
        'each folder in front of the chosen one falls from its row to below the screen, front one first; each next starts 40 ms later and takes 20 ms longer; with many folders the stagger is compressed to at most seven intervals',
      durationMs: 600,
      staggerMs: 40,
      easing: {
        name: 'accelerating curve sampled from the source video',
        value:
          'linear(0, 0.006 11.11%, 0.027 22.22%, 0.066 33.33%, 0.133 44.44%, 0.244 55.56%, 0.432 66.67%, 0.701 77.78%, 0.904 88.89%, 1)'
      }
    },
    {
      part: 'folder',
      when: 'select: reveal',
      property: 'transform: translateY',
      change:
        'the chosen folder and those behind it slide down to their new rows with the last exit’s timing (its delay and its 600 ms plus 20 ms per earlier exit), uncovering the chosen sheet as the front ones leave',
      durationMs: 600,
      easing: {
        name: 'accelerating curve sampled from the source video',
        value:
          'linear(0, 0.006 11.11%, 0.027 22.22%, 0.066 33.33%, 0.133 44.44%, 0.244 55.56%, 0.432 66.67%, 0.701 77.78%, 0.904 88.89%, 1)'
      }
    },
    {
      part: 'folder',
      when: 'select: depth change',
      property: 'z-index',
      change:
        'the outgoing folders move to the back of the depth order at once, only after every one of them has left the screen, so nothing visible jumps in depth',
      durationMs: 0,
      easing: { name: 'instant', value: 'no transition: the folders are off screen' }
    },
    {
      part: 'folder',
      when: 'select: return',
      property: 'transform: translateY; visibility',
      change:
        'the outgoing folders rise from beneath the chosen sheet to their rows at the back, in the order they left; each takes 30 ms longer than the one before; they stay hidden until their own animation starts',
      durationMs: 500,
      delayMs: 80,
      staggerMs: 60,
      easing: { name: 'fitted ease-out', value: 'cubic-bezier(0.16, 0.8, 0.25, 1)' }
    },
    {
      part: 'folder',
      when: 'pull, release, gather, unfold',
      property: 'transform: translateY',
      change:
        'the held tab’s folder follows the finger with no duration; the others chase their rows with a speed-limited follower and settle the same way on release, a screen-height move taking 600 ms including 1/6 s of acceleration and braking',
      durationMs: 600,
      easing: {
        name: 'speed-limited follower',
        value:
          'top speed: the deck’s height per 0.433 s; acceleration: 6 × top speed per second; brakes once speed² reaches 2 × acceleration × distance left'
      }
    },
    {
      part: 'tab',
      when: 'sort, gather, unfold, rail scroll',
      property: 'transform: translateX',
      change:
        'the held tab follows the finger with no duration; the others chase their slots at the deck’s width per second, so a deck-wide move takes 1000 ms at top speed plus 1/6 s for acceleration and braking, and longer journeys take longer instead of everything arriving together; a fast release on the rail drifts up to 90 px and the rail eases back from either end',
      durationMs: 1000,
      easing: {
        name: 'speed-limited follower',
        value:
          'top speed: 100 cqw per second; acceleration: 6 × top speed per second; brakes once speed² reaches 2 × acceleration × distance left'
      }
    }
  ],
  pitfalls: [
    {
      rule: 'Change depth only off screen.',
      why: 'Raising a folder’s `z-index` while it is visible makes it pop over its neighbours. Let the outgoing folders leave first, then reorder.'
    },
    {
      rule: 'Do not hand off to a snapshot.',
      why: 'An early version animated a decorative copy at the back while the original was still leaving. The copy drifted from the real content and needed a timed swap; letting the real folders return after they clear the screen is simpler and exact.'
    },
    {
      rule: 'Interrupt from the painted pose.',
      why: 'A drag that starts during an exit must read every folder’s on-screen position before cancelling the CSS animation, then continue from there, or the deck jumps.'
    },
    {
      rule: 'Suppress the click after a drag.',
      why: 'The release of a drag over a tab is also a click on it; without suppression, gathering the deck would select the tab under the finger.'
    },
    {
      rule: 'Use thresholds, not distances.',
      why: 'A drag starts after 6 px; the rail and the stack switch after 24 px of vertical travel; a pulled rear tab is chosen past half the resting spread, clamped to 48 to 90 px, using the release coordinate even if the last move was not painted. Without these, every tap becomes a tiny drag.'
    },
    {
      rule: 'Let the content keep native scrolling.',
      why: 'Only tabs start deck gestures by default; tabs have `touch-action: none`, sheets keep theirs. Mark controls that must never drag the deck with `data-tabs-no-drag`.'
    },
    {
      rule: 'Stop motion variables at the content.',
      why: 'The wrapper’s moving CSS variables are inherited by everything inside; resetting them at the content boundary keeps each frame from restyling the whole sheet.'
    },
    {
      rule: 'Cap the folders in the stack.',
      why: 'A tall staircase eats the screen. The package exposes at most eight folders in the stack (`maxExpandedCards`); the rest stay mounted and reachable from the rail.'
    },
    {
      rule: 'Keep hover extra.',
      why: 'Nothing in the deck depends on hover, so pens and fingers get the whole feature.'
    },
    {
      rule: 'Decide on reduced motion explicitly.',
      why: 'The package keeps its motion regardless of the system preference, as the original demo did; a product should decide this explicitly.'
    }
  ],
  related: [
    {
      slug: 'side-menu',
      relation:
        'Also a page turned into a card, but a single one that steps aside to uncover a menu; here every page is a card in the deck.'
    },
    {
      slug: 'docking',
      relation:
        'Docked panels group their tabs in a flat strip that only switches panels; here the tabs keep their depth and the deck moves.'
    }
  ],
  sources: [
    {
      label: 'Stacked folders concept, the post with the video',
      href: 'https://x.com/slavakornilov/status/2096724597080989846',
      author: 'Slava Kornilov'
    },
    { label: 'Card Stack in the examples hub', href: '/card-stack', author: 'this workspace' }
  ],
  implementations: [
    {
      label: 'The headless controller: depth, gestures, rail and choreography',
      path: 'packages/card-stack/src/createCardStack.ts'
    },
    {
      label: 'The module classes: exit, reveal and return keyframes and their curves',
      path: 'packages/card-stack/src/CardStack.module.css'
    },
    {
      label: 'The speed-limited follower that settles tabs and folders outside the choreography',
      path: 'packages/card-stack/src/primitives/createTabMotion.ts'
    },
    {
      label: 'The deck component, binding the controller to its markup',
      path: 'packages/card-stack/src/CardStack.tsx'
    },
    { label: 'Folder skin of the original design', path: 'apps/folder-tabs/src/FolderStack.tsx' },
    { label: 'Notebook skin, a second consumer', path: 'apps/folder-tabs/examples/Notebook.tsx' },
    { label: 'Motion measured from the source video', path: 'apps/folder-tabs/motion-reference.md' }
  ],
  story: async (play) => {
    await play.frame('Five folders, back to front; each tab peeks out above the folder in front of it. 05 is open.');
    await play.click(dark);
    await play.wait(250);
    await play.frame('A press on the dark tab 02: the three folders in front of it start to fall, front one first.');
    await play.wait(150);
    await play.frame('They accelerate; 02 and 01 slide down to their new rows, uncovering 02’s sheet.');
    await play.wait(150);
    await play.frame('05 is gone; 04 and 03 follow it out of the bottom, and 02 is almost in its row.');
    await play.wait(300);
    await play.frame(
      'All three are off screen: only now do they move to the back, hidden until each starts to rise behind 01.'
    );
    await play.wait(150);
    await play.frame('They rise in the order they left, each a little later and slower than the one before.');
    await play.wait(150);
    await play.frame('The ease-out curve brakes them into their rows at the back.');
    await play.wait(350);
    await play.frame('02 is open; the three rose again behind it, in the same order.');
    await play.moveTo(dark);
    play.down();
    await play.wait(140);
    await play.moveTo({ ...dark, y: -0.3 }, { durationMs: 350 });
    await play.frame(
      'Dragging a tab up gathers the deck as the finger goes: the rows close up and the tabs spread sideways.'
    );
    await play.moveTo({ ...dark, y: -0.3 }, { durationMs: 350 });
    await play.wait(120);
    play.up();
    await play.wait(800);
    await play.frame('Gathered: one row of tabs, as in a browser; 02 stays open.');
    await play.moveTo(dark);
    play.down();
    await play.wait(140);
    await play.moveTo({ ...dark, y: 7 }, { durationMs: 1000 });
    await play.wait(250);
    await play.frame('Pulling a tab down unfolds the deck again and spreads it while the finger holds.');
    play.up();
    await play.wait(80);
    await play.frame('On release the folders chase their rows back at a capped speed.');
    await play.wait(820);
    await play.drag({ part: 'tab', nth: 4, x: -1.1 }, { from: { part: 'tab', nth: 4 }, durationMs: 1100 });
    await play.wait(1000);
    await play.frame(
      'Dragging a tab sideways sorts the tabs; the neighbours make room and every folder keeps its depth.'
    );
  }
});
