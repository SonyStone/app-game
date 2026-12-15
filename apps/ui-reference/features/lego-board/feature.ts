import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Widget board',
  summary:
    'Parts lie on a plate of grid cells like LEGO tiles; in Edit the user drags them and sizes them by a corner in whole cells, the neighbours in the way slide aside, and each part shows more as it grows.',
  aliases: [
    { name: 'LEGO UI', where: 'Paint, /paint/lego' },
    { name: 'Snap-grid board' },
    { name: 'Widget grid', where: 'Android and iOS home screens' },
    { name: 'Home-screen widgets', where: 'Android: widgets resized in cells, layouts per size' },
    { name: 'Dashboard grid', where: 'Grafana, Home Assistant, Notion-style dashboards' },
    { name: 'Bento grid editor' },
    { name: 'Gridstack', where: 'gridstack.js' },
    { name: 'react-grid-layout', where: 'React' },
    { name: 'Customizable toolbar', where: 'when its tools sit on a grid' }
  ],
  misnomers: [
    'tiles that push each other when you drag one',
    'UI built from blocks like LEGO',
    'widgets on a grid that rearrange themselves',
    'drag and drop dashboard where cards make room',
    'resize a widget and it shows more stuff',
    'конструктор интерфейса как лего',
    'плашки на сетке, которые раздвигают соседей',
    'панель с кубиками, которые можно таскать и растягивать',
    'виджеты как на андроиде, только для панели инструментов'
  ],
  tags: [
    'customizable',
    'grid-snap',
    'motion:push-apart',
    'layout',
    'panels',
    'workspace',
    'gesture:drag',
    'gesture:resize',
    'gesture:tap',
    'edit-mode',
    'adaptive-content',
    'input:mouse',
    'input:touch',
    'input:pen',
    'origin:paint'
  ],
  parts: [
    {
      part: 'work',
      name: 'Work area',
      role: 'The app the plate floats over. Edit shrinks it into a rounded card above the box of parts instead of covering it, so what is being edited stays in view.',
      phrase: 'the screen shrinks when I press Edit'
    },
    {
      part: 'plate',
      name: 'Plate',
      role: 'The panel the parts lie on: a whole number of cells plus a small border. In Edit a dashed outline marks it.',
      phrase: 'the panel with the buttons'
    },
    {
      part: 'grip',
      name: 'Grip strip',
      role: 'A thin strip along the plate’s top with a row of dots. Dragging it moves the plate, in Live and in Edit; it does nothing else.',
      phrase: 'the dotted bar to move the panel'
    },
    {
      part: 'board',
      name: 'Cells and studs',
      role: 'The grid inside the plate. Each part is placed by its top-left cell and its span, such as 2×1. In Edit a small ring, a stud, marks every cell, so the free cells where a part can land are visible; a press on free cells drops the selection.',
      phrase: 'the dots on the grid'
    },
    {
      part: 'part',
      name: 'Part',
      role: 'A tile covering whole cells; parts never overlap. In Edit a press selects and lifts it, outlined, and a drag moves it in whole cells, pushing the parts in its way right or down.',
      phrase: 'the tiles, the widgets'
    },
    {
      part: 'print',
      name: 'Print',
      role: 'What a part shows, edge to edge, chosen by its span as a home-screen widget picks a layout: an icon at 1×1, a label beside it at 2×1, a slider at 3×1, a vertical slider when tall, a chart at 2×2.',
      phrase: 'it shows more when it gets bigger'
    },
    {
      part: 'handle',
      name: 'Resize handle',
      role: 'A round knob on the selected part’s bottom-right corner, only in Edit and only on the one selected part. Drawn small, pressed through a finger-sized area that reaches past the part. Dragging it sizes the part from its top-left cell in whole cells.',
      phrase: 'the circle in the corner to stretch it'
    },
    {
      part: 'landing',
      name: 'Landing spot',
      role: 'A dashed outline, only while a part is dragged, on the cells the lifted part will take on release. It snaps from cell to cell while the lifted part follows the pointer freely, raised by a shadow.',
      phrase: 'the dotted outline where it will drop'
    },
    {
      part: 'tray',
      name: 'Box of parts',
      role: 'A strip along the bottom, only in Edit, where new parts come from and unwanted ones go. The demo shows it without behaviour.',
      phrase: 'the shelf of pieces at the bottom'
    },
    {
      part: 'edit',
      name: 'Edit / Done',
      role: 'One button that switches the mode. Outside Edit there is no grid, no handle and no dragging, and the parts just work.',
      phrase: 'the button to rearrange'
    }
  ],
  motion: [
    {
      part: 'work',
      when: 'Edit and Done',
      property: 'transform: translateY, scale; border-radius',
      change: 'full size → scaled to 0.8 from its top centre and moved down 2.5%, corners 0 → 12 px, with a shadow',
      durationMs: 480,
      easing: 'easeOutQuint'
    },
    {
      part: 'tray',
      when: 'Edit and Done',
      property: 'transform: translateY',
      change: 'rises from below the bottom edge (100%) into place, together with the work area',
      durationMs: 480,
      easing: 'easeOutQuint'
    },
    {
      part: 'board',
      when: 'Edit and Done',
      property: 'opacity (studs)',
      change: 'studs fade 0 → 1; the plate’s dashed outline appears at once',
      durationMs: 300,
      easing: 'ease'
    },
    {
      part: 'part',
      when: 'push, resize and drop',
      property: 'left, top, width, height',
      change:
        'pushed parts slide to their new cells and a resized part grows or shrinks to its new span, so the push reads as one part shoving the others; the print switches look at once',
      durationMs: 260,
      easing: 'easeOutQuint'
    },
    {
      part: 'part',
      when: 'drag and drop',
      property: 'translate',
      change:
        'while held, the lifted part follows the pointer directly, unsnapped; on release it glides from under the pointer onto its landing cells',
      durationMs: 260,
      easing: 'easeOutQuint'
    },
    {
      part: 'part',
      when: 'lift and drop',
      property: 'scale; box-shadow',
      change: 'rises to 1.05 with a deep shadow (0 10px 24px, 16% black) on press, back to 1 on release',
      durationMs: 200,
      easing: 'ease'
    },
    {
      part: 'landing',
      when: 'drag',
      property: 'left, top',
      change: 'glides to the next cell whenever the lifted part’s nearest cell changes',
      durationMs: 120,
      easing: 'easeOut'
    },
    {
      part: 'handle',
      when: 'resize and push',
      property: 'left, top',
      change: 'stays on the selected part’s bottom-right corner, sliding with it',
      durationMs: 260,
      easing: 'easeOutQuint'
    }
  ],
  pitfalls: [
    {
      rule: 'Push in chains.',
      why: 'Pushing only the parts the dropped one overlaps is not enough: a pushed part lands on the next one. Push in a queue and keep each chain’s direction, or two parts can push each other back and forth forever.'
    },
    {
      rule: 'Decide what happens at the board’s edge.',
      why: 'On a plate of fixed size a push can run out of room. The demo then tries the other direction and, if neither fits, refuses the move and keeps the last layout that fitted; Paint grows the plate instead. Pick one, but never let parts overlap or leave the plate, and check the final layout for overlaps, since a part pushed down can land on the part being placed.'
    },
    {
      rule: 'Compute every move from the board as the drag began.',
      why: 'Applying each pointer move to the previous move’s result makes pushes pile up: a part dragged across a row and back leaves the row shoved aside.'
    },
    {
      rule: 'Snap only the landing spot, not the lifted part.',
      why: 'A part that jumps from cell to cell under the pointer feels stuck.'
    },
    {
      rule: 'Consider waiting before a push.',
      why: 'Paint waits 220 ms of rest over a spot before it pushes, as Android’s launcher does, so parts the user only passes over stay still. The demo pushes at once to stay short.'
    },
    {
      rule: 'Follow only the pointer that started the drag.',
      why: 'A window listener sees every pointer’s moves, including a second finger and, in this reference, the scripted pointers of other previews.'
    },
    {
      rule: 'Measure the pointer against the board’s box on screen at every move.',
      why: 'Edit shrinks the board with a transform and the page may scroll; adding up screen pixels from the press drifts. Measure in cells instead.'
    },
    {
      rule: 'Load saved boards with unknown parts.',
      why: 'A board saved by a newer version, or a part whose kind was removed, must not brick the board: keep the record as it was, show a placeholder tile at its cells and save it back untouched. Paint keeps unreadable records under a symbol and writes them back.'
    },
    {
      rule: 'Isolate each part’s failures.',
      why: 'One broken part must not stop the app. Render each part inside its own error boundary (`Errored` in Solid 2), with a small broken tile and a retry; the demo wraps each part’s print.'
    },
    {
      rule: 'Choose content per size; do not scale it.',
      why: 'A 1×1 icon blown up to 2×2 wastes the room, and a chart squeezed into 1×1 is unreadable. Choose a look per span.'
    },
    {
      rule: 'Draw the handle small and give it a larger press area.',
      why: 'A knob big enough for a finger covers a small part; a press area that reaches past the part keeps it easy to hit.'
    }
  ],
  related: [
    {
      slug: 'docking',
      relation:
        'Docked panels split the screen into regions with free sizes; on a widget board parts take whole cells inside one plate and push each other instead of splitting.'
    },
    {
      slug: 'side-menu',
      relation:
        'Both make room instead of covering: the side menu moves the page aside, Edit here shrinks it to a card above the box of parts.'
    },
    {
      slug: 'card-stack',
      relation:
        'Cards in a deck overlap and change depth; parts on a board never overlap, they only move along the grid.'
    }
  ],
  sources: [{ label: 'Paint: LEGO variant', href: '/paint/lego', author: 'this workspace' }],
  implementations: [
    { label: 'Placement: push-apart, resize, panel frames', path: 'apps/paint/src/variants/lego/board.ts' },
    { label: 'Drags, selection, studs, box of parts and kits', path: 'apps/paint/src/variants/lego/BoardView.tsx' },
    {
      label: 'Part host: failure isolation, missing kinds, Edit mode',
      path: 'apps/paint/src/variants/lego/PartFrame.tsx'
    },
    { label: 'Looks per size, Android-style', path: 'apps/paint/src/variants/lego/looks.ts' },
    { label: 'Saved boards that keep unknown parts', path: 'apps/paint/src/variants/lego/partStorage.ts' }
  ],
  story: async (play) => {
    await play.frame('Live: the parts just work; no grid, studs or handles.');
    await play.click('edit');
    await play.wait(80);
    await play.frame('Edit: the page starts to shrink, the studs fade in and the box of parts rises.');
    await play.wait(120);
    await play.frame('Half way: the page is becoming a card above the box.');
    await play.wait(450);
    await play.frame('Edit: studs mark the cells, and the page shrinks to make room for the box of parts.');
    // D is carried almost to the edge of E's cell, then across it quickly, so the frames show the push from its start.
    await play.moveTo('part-d');
    play.down();
    await play.wait(140);
    await play.moveTo({ part: 'board', x: 0.95 / 6, y: 3.05 / 4 }, { durationMs: 500 });
    await play.moveTo({ part: 'board', x: 1.35 / 6, y: 2.65 / 4 }, { durationMs: 60 });
    await play.frame(
      'D, lifted, crosses onto E: E starts to slide right, and a dashed outline shows where D will land.'
    );
    await play.wait(100);
    await play.frame('E shoves G along on the same curve.');
    await play.wait(250);
    await play.frame('Held: the row has made room; D stays under the pointer, off the grid.');
    play.up();
    await play.wait(80);
    await play.frame('Released: D glides from under the pointer onto its landing spot.');
    await play.wait(250);
    await play.frame('Dropped: D sits on its cell, selected, with its corner handle.');
    await play.moveTo('handle');
    play.down();
    await play.wait(140);
    await play.moveTo({ part: 'board', x: 2.45 / 6, y: 3 / 4 }, { durationMs: 450 });
    await play.moveTo({ part: 'board', x: 3 / 6, y: 3 / 4 }, { durationMs: 60 });
    await play.frame(
      'The handle crosses a cell edge: D widens to 2×1 and gets a label at once; E and G start to move.'
    );
    await play.wait(100);
    await play.frame('E and G settle one cell to the right.');
    await play.wait(250);
    play.up();
    await play.wait(150);
    await play.frame('At 2×1 the part shows a label; it grows only in whole cells.');
    await play.drag({ part: 'board', x: 3 / 6, y: 1 }, { from: 'handle', durationMs: 700 });
    await play.wait(450);
    await play.frame('At 2×2 it shows a chart, as a home-screen widget shows more when it is larger.');
    await play.click('edit');
    await play.wait(80);
    await play.frame('Done: the handle goes, the studs fade and the page grows back.');
    await play.wait(620);
    await play.frame('Done: studs, handle and box go; the parts keep their new places.');
  }
});
