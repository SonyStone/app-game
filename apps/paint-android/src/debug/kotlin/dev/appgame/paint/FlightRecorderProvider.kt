package dev.appgame.paint

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.Process
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Debug-only `adb shell content call` endpoint for pulling synchronized native + WebView flight dumps from the tablet
 * on demand, with zero UI interruption and zero race timers.
 *
 * Usage from host:
 *   `adb shell content call --uri content://dev.appgame.paint.flight/ --method dump [--arg "optional note"]`
 */
class FlightRecorderProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        val callerUid = Binder.getCallingUid()
        if (callerUid != Process.SHELL_UID && callerUid != Process.ROOT_UID) {
            throw SecurityException("FlightRecorderProvider is restricted to adb shell")
        }

        if (method != "dump") {
            throw IllegalArgumentException("Unknown method: $method")
        }

        val ctx = context ?: throw IllegalStateException("ContentProvider has no context")
        val note = arg?.trim().orEmpty()
        val nativeSnap = DebugFlightHub.snapshotNative()
        val (jsStatus, jsDump) = DebugFlightHub.requestJsDump(note)

        val id = buildDumpId(jsDump)
        val root = File(ctx.filesDir, DUMPS_DIR).apply { mkdirs() }
        val tmpDir = File(root, "$id.tmp").apply { mkdirs() }
        val finalDir = File(root, id)

        File(tmpDir, "native-motion.json").writeText(nativeSnap.motion.toString())
        File(tmpDir, "console.json").writeText(nativeSnap.console.toString())

        var jsEventCount = 0
        if (jsDump != null) {
            val recording = jsDump.optJSONObject("recording")
            val flight = jsDump.optJSONObject("flight")
            if (recording != null) {
                recording.put("id", id)
                jsEventCount = recording.optJSONArray("events")?.length() ?: 0
                File(tmpDir, "recording.json").writeText(recording.toString())
            }
            if (flight != null) {
                File(tmpDir, "flight.json").writeText(flight.toString())
            }
        }

        val meta = JSONObject()
            .put("id", id)
            .put("note", note)
            .put("jsStatus", jsStatus)
            .put("nativeSamples", nativeSnap.sampleCount)
            .put("consoleEntries", nativeSnap.consoleCount)
            .put("jsEvents", jsEventCount)
        File(tmpDir, "meta.json").writeText(meta.toString())

        if (finalDir.exists()) {
            finalDir.deleteRecursively()
        }
        tmpDir.renameTo(finalDir)
        pruneOldDumps(root)

        return Bundle().apply {
            putString("id", id)
            putString("jsStatus", jsStatus)
            putInt("nativeSamples", nativeSnap.sampleCount)
            putInt("consoleEntries", nativeSnap.consoleCount)
            putInt("jsEvents", jsEventCount)
        }
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    private fun buildDumpId(jsDump: JSONObject?): String {
        val fromJs = jsDump?.optJSONObject("recording")?.optString("id").orEmpty()
        if (fromJs.isNotBlank() && !fromJs.contains('/') && !fromJs.contains("..")) {
            return fromJs
        }

        val formatter = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US)
        return "${formatter.format(Date())}_flight"
    }

    private fun pruneOldDumps(root: File) {
        val dirs = root.listFiles()?.filter { it.isDirectory && !it.name.endsWith(".tmp") }
            ?.sortedByDescending { it.lastModified() } ?: return
        for (stale in dirs.drop(MAX_KEPT_DUMPS)) {
            stale.deleteRecursively()
        }
    }

    private companion object {
        const val DUMPS_DIR = "flight-dumps"
        const val MAX_KEPT_DUMPS = 5
    }
}
