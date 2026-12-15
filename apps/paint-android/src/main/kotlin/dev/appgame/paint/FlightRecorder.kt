package dev.appgame.paint

import android.app.Activity
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage

/**
 * Hooks for the debug-only native flight recorder. The release source set binds [createFlightRecorder] to a no-op so
 * no recording buffers or providers are compiled into release APKs.
 */
interface FlightRecorder {
    fun attach(activity: Activity, bridge: ShellBridge)
    fun detach(activity: Activity)
    fun onTouch(event: MotionEvent, view: View)
    fun onGenericMotion(event: MotionEvent, view: View)
    fun onConsole(message: ConsoleMessage)
    fun onLifecycle(name: String)
}
