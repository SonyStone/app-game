# Timeline scrubber

A timeline scrubber maps a horizontal track to video frames. The playhead marks the current frame; separate shaded ranges show which frames are loaded. The ruler supplies frame coordinates. This demo uses 121 frames indexed from 0 to 120, with three buffered segments.

## Interactions

Play advances ten frames per second and loops at the end. Press the playhead or track with mouse, touch or pen to pause and seek. Dragging follows the pointer even outside the track and clamps at the endpoints. Releasing resumes playback only if it was playing before the press. A track tap jumps directly. Cancellation, lost capture and window blur also finish the scrub and restore prior playback.

Focus the track and use Left/Down or Right/Up to seek one frame. Shift changes the step to ten frames; Home and End seek the first and last frame. Keyboard seeking preserves playback state. Unloaded gaps remain seekable; a real media player would request their data separately.

## How to build it

Create `createScrubber({ frames, current, loaded, onScrubStart, onSeek })` inside a Solid owner. The first three inputs are accessors. `frames` is a finite frame count, `current` is the authoritative index, and `loaded` contains inclusive frame pairs. Update current synchronously in `onSeek`. Spread `track` onto a labelled element with `touch-action: none`. Draw `fraction()` as the playhead position and `buffered()` as percentage segments. Invalid, reversed and wholly out-of-bounds loaded ranges are omitted; partially loaded ranges are clipped.

`onScrubStart` pauses the player and returns an optional finish callback. Capture whether playback was running there and restore that state in the returned callback. It runs once on release or interruption. Disposal releases capture and removes listeners without calling application callbacks or writing signals. The demo owns and clears its playback timer.

The extraction retains the film annotation timeline's integer mapping, enlarged playhead target and disjoint loaded ranges. It replaces target-relative `offsetX` with viewport `clientX` against the track rectangle. It adds explicit zero-based bounds, ignores empty clips and track widths below one CSS pixel, tracks one pointer, and provides keyboard operation and resume handling. The original RxJS pointer stream is replaced by owner-scoped Solid Primitives listeners and pointer capture.

The sequence editor experiments with draggable value points: circles move animation values vertically. That is a keyframe or graph editor interaction with different editing semantics, so this entry names it as a related source without implementing it.

## Accessibility

The track is a named, focusable horizontal slider with minimum, maximum, current value and frame text. A visible focus outline identifies the keyboard target. Empty clips expose a disabled slider. Play is a native button with its current action and pressed state. The marker has a 28 by 44 px target within the full-height track. Buffer shading is decorative and never blocks interaction. Seeking has no animated lag; every movement maps directly to an integer frame.

A square moves and rotates with the selected frame so seeking remains visible without text. Gallery previews hide frame and playback readouts and instructions; the numeric ruler remains as the timeline scale.
