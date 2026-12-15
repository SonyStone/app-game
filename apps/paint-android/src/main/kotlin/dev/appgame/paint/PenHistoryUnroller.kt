package dev.appgame.paint

import android.view.MotionEvent

/**
 * Unrolls batched Android `MotionEvent` historical samples for active pen `ACTION_MOVE` events into single-sample
 * `MotionEvent` dispatches before they enter `WebView`.
 *
 * Even with `requestUnbufferedDispatch`, Android packs stylus HID packets that arrive while the UI thread is rendering
 * into `MotionEvent` history (`historySize > 0`). Chromium Android WebView drops those historical samples before
 * dispatching `pointerrawupdate` / `getCoalescedEvents()`, turning a 308 Hz pen stream into ~114 Hz. Dispatching each
 * sample as its own zero-history `MotionEvent` preserves the original timestamps, coordinates, pressure, tilt, and
 * orientation through WebView's standard trusted `PointerEvent` pipeline without any JS bridge or synthetic events.
 */
class PenHistoryUnroller {
    private var cachedCount = 0
    private var props = emptyArray<MotionEvent.PointerProperties>()
    private var coords = emptyArray<MotionEvent.PointerCoords>()

    /**
     * Dispatches [event] through [dispatch]. Batched pen `ACTION_MOVE` events are split into strictly ordered
     * single-sample events (all historical samples, then the current sample); all other events pass through untouched.
     */
    fun dispatch(event: MotionEvent, dispatch: (MotionEvent) -> Boolean): Boolean {
        val historySize = event.historySize
        if (event.actionMasked != MotionEvent.ACTION_MOVE || historySize == 0 || !event.hasPenPointer()) {
            return dispatch(event)
        }

        val pointerCount = event.pointerCount
        ensureCapacity(pointerCount)
        for (p in 0 until pointerCount) {
            event.getPointerProperties(p, props[p])
        }

        var handled = false
        for (h in 0 until historySize) {
            for (p in 0 until pointerCount) {
                event.getHistoricalPointerCoords(p, h, coords[p])
            }

            if (dispatchSingle(event, event.getHistoricalEventTime(h), pointerCount, dispatch)) {
                handled = true
            }
        }

        for (p in 0 until pointerCount) {
            event.getPointerCoords(p, coords[p])
        }

        if (dispatchSingle(event, event.eventTime, pointerCount, dispatch)) {
            handled = true
        }

        return handled
    }

    private fun dispatchSingle(
        source: MotionEvent,
        eventTime: Long,
        pointerCount: Int,
        dispatch: (MotionEvent) -> Boolean
    ): Boolean {
        val single = MotionEvent.obtain(
            source.downTime,
            eventTime,
            source.action,
            pointerCount,
            props,
            coords,
            source.metaState,
            source.buttonState,
            source.xPrecision,
            source.yPrecision,
            source.deviceId,
            source.edgeFlags,
            source.source,
            source.flags
        )
        return try {
            dispatch(single)
        } finally {
            single.recycle()
        }
    }

    private fun ensureCapacity(pointerCount: Int) {
        if (cachedCount == pointerCount) {
            return
        }

        cachedCount = pointerCount
        props = Array(pointerCount) { MotionEvent.PointerProperties() }
        coords = Array(pointerCount) { MotionEvent.PointerCoords() }
    }
}

/** Whether any active pointer in the event is a stylus tip or eraser. */
fun MotionEvent.hasPenPointer(): Boolean {
    for (p in 0 until pointerCount) {
        val tool = getToolType(p)
        if (tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER) {
            return true
        }
    }

    return false
}
