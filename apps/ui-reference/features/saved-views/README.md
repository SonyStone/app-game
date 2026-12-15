# Saved view strip

A saved view strip is a row of camera bookmarks. Each thumbnail remembers a position, zoom and rotation rather than a separate document. Clicking flies to that camera. Dragging across the row follows a continuous route between the saved views.

## Interactions

The demo starts with three detail views. Save view stores the displayed camera as a fourth bookmark. Saving again replaces that fourth slot to keep the demonstration compact. The strip buttons contain schematic DOM document previews. The main view draws white pages, picture artwork and text-line blocks with TypeGPU through the interpolated camera.

Click a thumbnail to fly. The camera pulls back while travelling, turns through the shorter rotation and ends exactly on the destination. Flight duration grows with perceived path length, bounded between 1.1 and 4 seconds. A new click interrupts the previous flight from the current displayed camera.

With a mouse or pen, press and move more than 4 horizontal CSS pixels to scrub. Thumbnail centers are whole route positions; the spaces between them interpolate along the flight path. Scrubbing stops an active flight. Release leaves the camera at that fractional position and suppresses the following pointer click. Moving near an end keeps the nearest thumbnail visible.

Touch drags scroll the strip natively; a tap visits a view. A vertical wheel scrolls an overflowing row horizontally, respecting its reading direction. Horizontal trackpad scrolling remains native. The demo fits four thumbnails into a small tile; reducing the available width exposes scrolling.

## How to build it

Copy `createViewStrip.ts` and supply an accessor of ordered stops, an interpolator, `onScrub` and `onVisit`. Spread `strip` on the scroll container and `thumbnail(index)` on each native button. The bindings manage pointer identity, capture, native touch scrolling and click suppression. `scrub(position)` and `visit(index)` also support external controls. Stops can be any value that the supplied interpolator understands. The caller owns saving and selection presentation.

`planFlight.ts` extracts the van Wijk and Nuij zoom-and-pan calculation from the viewer's `makeViewTour.ts`. Zoom is inverse magnification: a larger value shows more document. Use positive finite zoom values and finite camera coordinates. Its path interpolates geometric zoom for stationary cameras, pulls back during travel and wraps rotation to the shorter arc. Endpoint guards return exact saved values instead of floating-point approximations. The rotation value can wrap at the destination, but the rendered orientation remains equivalent.

The demo applies `easeFlight` to elapsed time and samples `planFlight.at`. Scrubbing samples the same path directly with no temporal easing. It cancels animation frames on interruption and unmount. It leaves out image capture, deletion, persistence, looping tours and the source tour's extra push-in and 1.4 second settling hold. A single demo visit finishes within the flight's 1.1–4 second duration.

`createViewStrip` combines the original `SavedViewStrip.tsx` pointer threshold and center mapping with `createSavedViews.ts` fractional interpolation. It adds pointer-matched termination and wheel unit conversion. Suppression remains a plain synchronous flag until the next press, so a delayed pointer click cannot accidentally fly after a scrub; keyboard activation still works.

## Accessibility

Save view and every thumbnail are native labelled buttons. Tab moves between them, and Enter or Space saves or visits. The nearest stop has `aria-pressed`, while a polite output reports the destination or fractional route position. Focus has a visible outline. Document artwork is hidden from assistive technology.

Reduced motion makes visits immediate; continuous scrubbing still follows the pointer. Touch users can tap every saved destination without performing a scrub. Precise intermediate route positions are available through the headless `scrub` command for applications that add a keyboard slider.

The preview hides instructions and status text. Icon buttons retain accessible names on the interactive page.
