# Preset grid

A preset grid puts common numeric values beside a compact number button. It is useful for brush sizes and other tool settings that need both quick familiar values and occasional values between them. Here the dot previews the pointed size, while Saved shows the last committed size.

## Interactions

Press the number, slide onto a cell and lift to choose. A tap without movement leaves the popup open so a second tap can choose. Tapping the number again closes it. Mouse hover opens after 250 ms; a hovering pen opens immediately. Leaving the button, grid and the corridor between them closes a hover session.

The middle 40% of each cell returns its preset exactly. Toward either edge, the value moves geometrically halfway toward the adjacent preset. At the boundary between 32 and 40 it gives 36 after whole-number rounding. Exact fractional presets retain their precision. Rows are independent horizontal tracks; moving vertically chooses another row rather than interpolating vertically.

Every pointed value previews live. Release outside the cells, pointer cancellation, window blur or Escape restores the opening value. An outside press dismisses the popup and consumes the following click, so the workspace receives no accidental mark. Context menus are suppressed within this demo.

## How to build it

Use `placePresetGrid` to filter presets to the allowed range and place seven columns left of the button. It aligns the nearest preset's row with the press and then clamps to the available box. Supply smaller cell dimensions for small containers. The demo uses three rows to fit gallery tiles; Paint offers a longer brush size list.

`valueAt` excludes the header, padding and incomplete trailing cells. The default scale is logarithmic and requires positive presets and limits. For zero or negative ranges use `scale: 'linear'`. Supply `round` to control precision between presets; its default is whole numbers.

Create `createPresetGrid` under a Solid owner. Keep the committed value outside it. `onPreview` receives draft values and the original value on cancellation; `onPick` receives a successful choice once. Open with a geometry snapshot, then forward pointer commands. The state machine uses plain session state alongside reactive observations because several events can run before Solid flushes.

The demo binds window listeners with Solid Primitives, tracks the pressed pointer, captures it on the button and releases capture on completion or unmount. Listener and timer cleanup never writes signals. Synthetic events belonging to other gallery tiles are isolated. Host applications should scope keyboard handling and dismissal to their active popup and coordinate competing overlays.

## Accessibility

The trigger is a native labelled button with `aria-haspopup="dialog"` and `aria-expanded`. Tab to it, then press Enter or Space to open. Left and Right preview adjacent presets; Up and Down move seven presets. Enter or Space commits. Escape restores; Tab dismisses and follows normal focus navigation. Focus stays on the trigger throughout, and the committed value is a polite live region. Pointer-only interpolation always has an exact-preset keyboard alternative. For arbitrary typed values, pair this picker with a numeric field.

Previews keep the number button, brush dot and numeric preset cells. The title is removed; saved-value status, units and instructions stay on the feature page. Popup placement uses the full workspace height.
