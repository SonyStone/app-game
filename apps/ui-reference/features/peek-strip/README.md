# Peek-and-pick strip

A narrow colour history can fit many swatches, but a finger covers the one being touched. Pressing shows a larger swatch above the strip. Sliding inspects neighbouring colours without changing the current colour; lifting inside chooses the final one.

## Interactions

Press any segment with a mouse, finger or pen. The preview snaps to the segment under the pointer. Lift inside the strip to commit once. Slide outside either axis to hide the preview, then lift to cancel. Re-enter before lifting to resume. Escape, pointer cancellation and window blur also cancel.

A committed colour moves to the front of the recent history. `mergeSimilar` reuses the first existing colour whose CIE76 distance is strictly below 4, so repeated near-identical choices do not consume another slot. It preserves the existing representative rather than replacing it with the incoming colour. This is an insertion policy, not a cleanup pass over all old near-duplicates. The demo starts with twelve distinct colours.

## How to build it

`createPeekStrip` takes an items accessor and an `onPick` callback. Feed `begin`, `move` and `release` client coordinates, current strip bounds and the initiating pointer ID. `segmentAt` divides the horizontal extent into equal segments and rejects outside points on both axes. A gesture snapshots the choices so an external history update cannot change what the user is choosing. `preview` holds the segment index and value; draw the enlargement above that segment with pointer events disabled.

The demo binds window pointer events through Solid Primitives, which removes listeners on unmount. Every gesture command checks pointer identity. No timers or explicit pointer capture are needed. The strip disables native touch panning so a touch slide continues delivering pointer events.

The extraction turns Paint's vertical ten-segment strip into a horizontal twelve-segment demo. Paint clamps outside positions to the nearest colour; this version rejects them so lifting off-strip cancels. The standalone deduplication helper copies only the sRGB-to-D65-Lab conversion needed by the source's CIE76 rule. Its inputs are opaque `#rrggbb` colours, and callers set history capacity with `slice`.

## Accessibility

Each segment is a native button labelled with its hex colour. Tab focuses a segment; Enter or Space picks it directly, with the current choice exposed through `aria-pressed`. A visible focus ring identifies the focused segment. The current colour also appears as text in a polite live output, so colour alone is not the only confirmation. Pointer previews are decorative and hidden from assistive technology.

The dense segments are smaller than individual touch targets. The full strip accepts continuous sliding and shows a larger preview, but applications should also offer a larger palette such as a preset grid for users who need discrete targets.

Gallery previews hide the current colour text and gesture instructions. The current swatch, cancellation space and strip retain their layout.
