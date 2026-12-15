# Bottom sheet

A bottom sheet is a panel anchored to the bottom of a view. Its resting heights are called detents. This persistent example leaves the page behind it available, like a map card, and keeps a visible header even at peek height. Material calls the pattern a bottom sheet; UIKit exposes detents through UISheetPresentationController. Vaul calls its web version a drawer.

## Interactions

Drag the grabber or anywhere in the header with a mouse, finger or pen. The sheet follows directly between peek, half and full. Release slowly and it picks the nearest stop. Release above 0.3 CSS pixels per millisecond and it picks the first stop in that direction, with Paint's 4 px resting tolerance. Holding still for more than 80 ms clears the fling speed.

An upward drag inside the content expands the sheet before scrolling the list. A downward drag scrolls the list toward its beginning first. Once scrollTop reaches zero, any remaining movement lowers the sheet. This handoff also works within a single continuous gesture. Wheel and keyboard input scroll the content at full height. Pointer scrolling is direct and has no inertial tail in this demo.

Paint has two related variants. A two-finger pull anywhere raises or lowers the tray, leaving one finger free to select or carry parts. Landing the second finger cancels the first finger's selection or carry operation before taking over. While a part is being carried, the tray temporarily sinks to a 56 px put-away strip, then returns to its previous height. These variants belong to Paint's workspace and are not bound in this phone demo.

## How to build it

`createSheet.ts` extracts the state and stop selection from Paint's `createSheet.ts`, and accepts a reactive list of ascending pixel detents. Its `follow`, `settle` and `to` commands keep input separate from rendering. Positive release velocity means upward. A selected detent tracks size changes; an active drag stays clamped to the available heights.

The demo measures its phone with Solid Primitives' resize observer. Peek is the smaller of 72 px and 30% of the phone height, half is 52%, and full leaves 16 px above the panel. These replace Paint's closed, middle and full tray geometry. The demo uses the extracted controller directly and transitions height for 320 ms with easeOutQuint after release. Height changes keep the scroll viewport equal to the visible panel; direct dragging disables the transition.

The input binding tracks only the pointer that started the gesture. It consumes list scroll distance before changing sheet height and expands to full before allowing upward list scrolling. Native touch scrolling is disabled on these drag targets so the browser cannot cancel the stream during the handoff. Solid Primitives owns the window listeners; disposal releases any pointer capture without writing reactive state.

## Accessibility

Focus the grabber and use Arrow Up or Arrow Down to move one detent. Home selects peek and End selects full. The grabber exposes a slider with a named current value. The content is a named, focusable scroll region and supports native keyboard scrolling. Reduced-motion preferences remove settling animation.

This sheet is nonmodal, so it does not trap focus or hide the background. For a modal version, add a labelled dialog, a scrim, focus containment, Escape dismissal and restoration to the opener. Keep keyboard height controls even when the product also offers a multi-finger gesture.

Placeholder bars represent the places in the list. The named detent remains available to assistive technology and on the feature page; gallery previews hide its status text.
