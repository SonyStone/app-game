package dev.appgame.paint

import android.app.Activity
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage

/** Release builds omit the native flight recorder completely. */
fun createFlightRecorder(): FlightRecorder = object : FlightRecorder {
    override fun attach(activity: Activity, bridge: ShellBridge) = Unit
    override fun detach(activity: Activity) = Unit
    override fun onTouch(event: MotionEvent, view: View) = Unit
    override fun onGenericMotion(event: MotionEvent, view: View) = Unit
    override fun onConsole(message: ConsoleMessage) = Unit
    override fun onLifecycle(name: String) = Unit
}
