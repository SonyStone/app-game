package dev.appgame.paint

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Debug build implementation backed by [DebugFlightHub]. */
fun createFlightRecorder(): FlightRecorder = DebugFlightHub

/**
 * Process-local coordinator connecting [MainActivity] input hooks with [FlightRecorderProvider] so `adb shell content
 * call` can pull a synchronized native + JS flight dump at any moment without interrupting the user.
 */
object DebugFlightHub : FlightRecorder {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ring = NativeInputRing()
    private val activeBridge = AtomicReference<ShellBridge?>(null)
    private val activeActivity = AtomicReference<Activity?>(null)

    override fun attach(activity: Activity, bridge: ShellBridge) {
        activeActivity.set(activity)
        activeBridge.set(bridge)
        ring.recordLifecycle("attach")
    }

    override fun detach(activity: Activity) {
        if (activeActivity.compareAndSet(activity, null)) {
            activeBridge.set(null)
        }
        ring.recordLifecycle("detach")
    }

    override fun onTouch(event: MotionEvent, view: View) {
        ring.recordMotion(event, view, generic = false)
    }

    override fun onGenericMotion(event: MotionEvent, view: View) {
        ring.recordMotion(event, view, generic = true)
    }

    override fun onConsole(message: ConsoleMessage) {
        ring.recordConsole(message)
    }

    override fun onLifecycle(name: String) {
        ring.recordLifecycle(name)
    }

    fun snapshotNative(): NativeInputRing.Snapshot = ring.snapshot()

    /**
     * Asks the active WebView page for its JS flight-recorder snapshot over [ShellBridge], blocking the caller's
     * Binder thread until the page replies or [timeoutMs] elapses. Never blocks the UI thread.
     */
    fun requestJsDump(note: String, timeoutMs: Long = 3500L): Pair<String, JSONObject?> {
        val bridge = activeBridge.get() ?: return "disconnected" to null
        val latch = CountDownLatch(1)
        val resultRef = AtomicReference<JSONObject?>(null)
        val statusRef = AtomicReference("timeout")

        mainHandler.post {
            if (!bridge.connected) {
                statusRef.set("disconnected")
                latch.countDown()
                return@post
            }

            bridge.request("flightDump", JSONObject().put("note", note), timeoutMs) { result ->
                if (result != null) {
                    resultRef.set(result)
                    statusRef.set("ok")
                } else {
                    statusRef.set("timeout")
                }
                latch.countDown()
            }
        }

        latch.await(timeoutMs + 500L, TimeUnit.MILLISECONDS)
        return statusRef.get() to resultRef.get()
    }
}
