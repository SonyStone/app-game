# Shared element transition

A small object becomes the container for its detail view. Its position and outline connect the two views, so opening a folder feels like entering the tile you chose. Flutter calls this a hero transition; Material calls this form a container transform. SwiftUI offers matched geometry effects, and the web has the View Transitions API.

## Interactions

Click or tap any folder tile to expand it. The grid fades out while the panel grows from that tile. The close button reverses the movement toward the same tile. Opening Archive starts from the bottom-right corner, rather than always zooming from the centre.

Enter and Space activate focused buttons. Escape inside the open panel closes it. Focus moves to the close button on open and returns to the source tile on close if it was inside the panel. Commands during the 480 ms morph are ignored. The demo changes only local state; it does not add browser history entries.

## How to build it

The demo uses `createMorph`, a local FLIP animation. Measure the source tile and the mounted panel in client coordinates. Translate the panel back to the tile's top-left, scale uniformly by the width ratio, and clip its bottom to the tile's height. Animate to the panel's natural transform and full clip. Closing plays those endpoints in reverse. Both boxes stay mounted with measurable layout; a hidden panel uses visibility rather than display. Keep them in the same untransformed coordinate system.

The panel keeps its content layout throughout the morph. Scaling uniformly avoids squashing text vertically, while clipping reveals more of the taller container. The grid and panel contents crossfade separately for 300 ms. The headless helper owns animations and cancels them on disposal; its completion callbacks never write state after unmount. No custom listener infrastructure is needed, and Escape stays scoped to this demo's root.

The app's cross-page version uses `navigateMorphing` from `packages/app-router/components/folder-transition.ts`:

1. Check for `document.startViewTransition` and reduced motion. If animation is unavailable or unwanted, navigate directly.
2. Give the visible source the single `folder` view-transition-name. Start a transition, clear the source's name inside its update callback, and navigate with router scrolling disabled.
3. Wait for the destination to mount, using a 16 ms timer poll with a 1.5 s deadline. Do not await requestAnimationFrame here: the transition holds rendering, so the frame you need may never arrive. If no target appears, complete navigation without the shared pair.
4. Finish finite CSS entrance animations on the target and outside it, leaving its descendants and infinite animations alone. Scroll the destination into view before measuring its final snapshot, then transfer the name to it.
5. The CSS uses the same 480 ms curve as this demo. Clip the snapshot image pair and use `object-fit: cover; object-position: top` on old and new snapshots. Remove the temporary root class and destination name when the transition finishes.

`createFolderHistoryMorph` installs a capture-phase popstate listener outside the router. It captures the visible tile or closing panel before the router replaces it, then replays the event inside the morph with a recursion guard. It leaves browser-provided visual transitions alone. `findFolderTile` waits until no folder panel remains, since the home page can keep the destination tile mounted behind an open panel.

The home page tracks how many folder entries it pushed. Its close button uses `history.go(-depth)` to skip that chain, while Back steps through it. A folder reached directly closes by navigating to the home page. When opening another folder, including a nested folder, start from the tile the person actually pressed, not an ancestor panel. Give only the matching destination the shared name.

Do not run the View Transitions API in a gallery tile. Its snapshots and rendering hold affect the entire document, and another preview's call would abort the running transition. This local implementation demonstrates the geometry without coordinating unrelated previews. It deliberately omits routing, history interception and asynchronous target discovery; use the app-router implementation for those requirements.

## Accessibility

Native buttons support mouse, touch, pen, Enter and Space. Each tile exposes aria-expanded and aria-controls; the panel is a labelled section rather than a modal dialog. The grid is inert while open, and the hidden panel is inert while closed. Keep the close button reachable and return focus only when it was in the closing panel, so closing does not steal focus from another region.

Reduced motion skips all animations and preserves the same navigation and focus behaviour. Missing Web Animations also switches immediately. For route navigation, preserve usable links and ordinary history behaviour when the View Transitions API is missing. Motion should explain the change, never be required to complete it.

The demo uses placeholder bars for folder names on the tiles and the expanded panel. Native button names and the panel label retain the folder name for assistive technology.
