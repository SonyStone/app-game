package dev.appgame.paint

import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage
import org.json.JSONArray
import org.json.JSONObject

/**
 * Fixed-capacity, zero-GC primitive ring buffer capturing native Android [MotionEvent]s (including historical stylus
 * samples), WebView console messages, and Activity lifecycle transitions for offline post-hoc diagnostics.
 */
class NativeInputRing(private val capacity: Int = 4096) {
    private val lock = Any()
    private val location = IntArray(2)

    private val eventTimeMs = LongArray(capacity)
    private val dispatchUptimeMs = LongArray(capacity)
    private val action = IntArray(capacity)
    private val pointerId = IntArray(capacity)
    private val toolType = IntArray(capacity)
    private val source = IntArray(capacity)
    private val buttons = IntArray(capacity)
    private val flags = IntArray(capacity)
    private val x = FloatArray(capacity)
    private val y = FloatArray(capacity)
    private val pressure = FloatArray(capacity)
    private val tilt = FloatArray(capacity)
    private val orientation = FloatArray(capacity)
    private val distance = FloatArray(capacity)
    private var head = 0
    private var size = 0

    private val consoleRing = ArrayDeque<JSONObject>(CONSOLE_CAPACITY)
    private val lifecycleRing = ArrayDeque<JSONObject>(LIFECYCLE_CAPACITY)

    fun recordMotion(event: MotionEvent, view: View, generic: Boolean) {
        val now = SystemClock.uptimeMillis()
        val density = view.resources.displayMetrics.density.coerceAtLeast(1f)
        view.getLocationInWindow(location)
        val ox = location[0].toFloat()
        val oy = location[1].toFloat()
        val masked = event.actionMasked
        val src = event.source
        val btns = event.buttonState
        val count = event.pointerCount
        val history = event.historySize

        synchronized(lock) {
            for (h in 0 until history) {
                val ht = event.getHistoricalEventTime(h)
                for (p in 0 until count) {
                    writeSlot(
                        t = ht,
                        now = now,
                        act = masked,
                        pid = event.getPointerId(p),
                        tool = event.getToolType(p),
                        src = src,
                        btns = btns,
                        flg = FLAG_HISTORICAL or (if (generic) FLAG_GENERIC else 0),
                        px = (event.getHistoricalX(p, h) - ox) / density,
                        py = (event.getHistoricalY(p, h) - oy) / density,
                        pr = event.getHistoricalPressure(p, h),
                        tl = event.getHistoricalAxisValue(MotionEvent.AXIS_TILT, p, h),
                        or = event.getHistoricalAxisValue(MotionEvent.AXIS_ORIENTATION, p, h),
                        ds = event.getHistoricalAxisValue(MotionEvent.AXIS_DISTANCE, p, h)
                    )
                }
            }

            val ct = event.eventTime
            for (p in 0 until count) {
                writeSlot(
                    t = ct,
                    now = now,
                    act = masked,
                    pid = event.getPointerId(p),
                    tool = event.getToolType(p),
                    src = src,
                    btns = btns,
                    flg = if (generic) FLAG_GENERIC else 0,
                    px = (event.getX(p) - ox) / density,
                    py = (event.getY(p) - oy) / density,
                    pr = event.getPressure(p),
                    tl = event.getAxisValue(MotionEvent.AXIS_TILT, p),
                    or = event.getAxisValue(MotionEvent.AXIS_ORIENTATION, p),
                    ds = event.getAxisValue(MotionEvent.AXIS_DISTANCE, p)
                )
            }
        }
    }

    fun recordConsole(message: ConsoleMessage) {
        val entry = JSONObject()
            .put("uptimeMs", SystemClock.uptimeMillis())
            .put("level", message.messageLevel().name)
            .put("message", message.message())
            .put("source", message.sourceId())
            .put("line", message.lineNumber())
        synchronized(lock) {
            if (consoleRing.size >= CONSOLE_CAPACITY) {
                consoleRing.removeFirst()
            }
            consoleRing.addLast(entry)
        }
    }

    fun recordLifecycle(name: String) {
        val entry = JSONObject()
            .put("uptimeMs", SystemClock.uptimeMillis())
            .put("event", name)
        synchronized(lock) {
            if (lifecycleRing.size >= LIFECYCLE_CAPACITY) {
                lifecycleRing.removeFirst()
            }
            lifecycleRing.addLast(entry)
        }
    }

    /** Captures a consistent snapshot of all native rings plus an exact multi-clock anchor. */
    fun snapshot(): Snapshot {
        val anchor = JSONObject()
            .put("uptimeMs", SystemClock.uptimeMillis())
            .put("elapsedRealtimeMs", SystemClock.elapsedRealtime())
            .put("wallMs", System.currentTimeMillis())

        val samples = JSONArray()
        val console = JSONArray()
        val lifecycle = JSONArray()
        var sampleCount: Int
        var consoleCount: Int

        synchronized(lock) {
            sampleCount = size
            for (i in 0 until size) {
                val slot = (head + i) % capacity
                val f = flags[slot]
                samples.put(
                    JSONObject()
                        .put("t", eventTimeMs[slot])
                        .put("now", dispatchUptimeMs[slot])
                        .put("action", actionName(action[slot]))
                        .put("pointerId", pointerId[slot])
                        .put("tool", toolName(toolType[slot]))
                        .put("source", source[slot])
                        .put("buttons", buttons[slot])
                        .put("hist", (f and FLAG_HISTORICAL) != 0)
                        .put("generic", (f and FLAG_GENERIC) != 0)
                        .put("x", round2(x[slot]))
                        .put("y", round2(y[slot]))
                        .put("pressure", round4(pressure[slot]))
                        .put("tilt", round4(tilt[slot]))
                        .put("orientation", round4(orientation[slot]))
                        .put("distance", round2(distance[slot]))
                )
            }

            consoleCount = consoleRing.size
            for (item in consoleRing) {
                console.put(item)
            }
            for (item in lifecycleRing) {
                lifecycle.put(item)
            }
        }

        val motionJson = JSONObject()
            .put("version", 1)
            .put("clockAnchor", anchor)
            .put("sampleCount", sampleCount)
            .put("samples", samples)
            .put("lifecycle", lifecycle)

        val consoleJson = JSONObject()
            .put("version", 1)
            .put("clockAnchor", anchor)
            .put("entries", console)

        return Snapshot(motionJson, consoleJson, sampleCount, consoleCount)
    }

    private fun writeSlot(
        t: Long,
        now: Long,
        act: Int,
        pid: Int,
        tool: Int,
        src: Int,
        btns: Int,
        flg: Int,
        px: Float,
        py: Float,
        pr: Float,
        tl: Float,
        or: Float,
        ds: Float
    ) {
        val slot = (head + size) % capacity
        if (size == capacity) {
            head = (head + 1) % capacity
        } else {
            size++
        }

        eventTimeMs[slot] = t
        dispatchUptimeMs[slot] = now
        action[slot] = act
        pointerId[slot] = pid
        toolType[slot] = tool
        source[slot] = src
        buttons[slot] = btns
        flags[slot] = flg
        x[slot] = px
        y[slot] = py
        pressure[slot] = pr
        tilt[slot] = tl
        orientation[slot] = or
        distance[slot] = ds
    }

    data class Snapshot(
        val motion: JSONObject,
        val console: JSONObject,
        val sampleCount: Int,
        val consoleCount: Int
    )

    private companion object {
        const val FLAG_HISTORICAL = 1 shl 0
        const val FLAG_GENERIC = 1 shl 1
        const val CONSOLE_CAPACITY = 256
        const val LIFECYCLE_CAPACITY = 128

        fun round2(value: Float): Double = kotlin.math.round(value * 100.0) / 100.0
        fun round4(value: Float): Double = kotlin.math.round(value * 10000.0) / 10000.0

        fun actionName(code: Int): String = when (code) {
            MotionEvent.ACTION_DOWN -> "down"
            MotionEvent.ACTION_UP -> "up"
            MotionEvent.ACTION_MOVE -> "move"
            MotionEvent.ACTION_CANCEL -> "cancel"
            MotionEvent.ACTION_POINTER_DOWN -> "pointer_down"
            MotionEvent.ACTION_POINTER_UP -> "pointer_up"
            MotionEvent.ACTION_HOVER_MOVE -> "hover_move"
            MotionEvent.ACTION_HOVER_ENTER -> "hover_enter"
            MotionEvent.ACTION_HOVER_EXIT -> "hover_exit"
            else -> "action_$code"
        }

        fun toolName(code: Int): String = when (code) {
            MotionEvent.TOOL_TYPE_STYLUS -> "pen"
            MotionEvent.TOOL_TYPE_ERASER -> "eraser"
            MotionEvent.TOOL_TYPE_FINGER -> "touch"
            MotionEvent.TOOL_TYPE_MOUSE -> "mouse"
            else -> "unknown"
        }
    }
}
