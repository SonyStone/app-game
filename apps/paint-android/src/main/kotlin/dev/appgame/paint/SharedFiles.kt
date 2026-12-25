package dev.appgame.paint

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Images other apps hand to Paint, from the share sheet or as the editor of a screenshot: [accept] copies each into the
 * cache, as the sender's permission to read it may end, and the page takes them.
 *
 * - `takeShared {}` answers `{"files":[{"url","name","mime"}]}`: those not taken yet, oldest first.
 * - The `shared` event tells a page already open that there are more.
 *
 * `url` serves the file at [ShellBridge.BUNDLED_ORIGIN] under [PATH], also to a page of a local dev server. The files
 * live until the shell starts again.
 */
class SharedFiles(private val context: Context, private val bridge: ShellBridge) : WebViewAssetLoader.PathHandler {
    private val folder = File(context.cacheDir, "shared")
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val files = mutableMapOf<String, SharedFile>()
    private val waiting = mutableListOf<String>()

    private class SharedFile(val file: File, val name: String, val mime: String)

    init {
        io.execute { folder.deleteRecursively() }
        bridge.command("takeShared") { _, reply -> reply.result(take()) }
    }

    /** Takes the images of [intent], if it shares any. */
    fun accept(intent: Intent) {
        val sources = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(stream(intent))
            Intent.ACTION_SEND_MULTIPLE -> streams(intent)
            Intent.ACTION_EDIT -> listOfNotNull(intent.data)
            else -> return
        }
        for (source in sources) {
            io.execute { copy(source, intent.type) }
        }
    }

    /** Serves `/shared/<id>` to the page. */
    override fun handle(path: String): WebResourceResponse? {
        val shared = synchronized(files) { files[path] } ?: return null
        val headers = mapOf("Access-Control-Allow-Origin" to "*", "Cross-Origin-Resource-Policy" to "cross-origin")
        return WebResourceResponse(shared.mime, null, 200, "OK", headers, shared.file.inputStream())
    }

    private fun take(): JSONObject {
        val taken = synchronized(files) {
            waiting.map { id -> id to files.getValue(id) }.also { waiting.clear() }
        }
        return JSONObject().put("files", JSONArray(taken.map { (id, shared) ->
            JSONObject()
                .put("url", "${ShellBridge.BUNDLED_ORIGIN}$PATH$id")
                .put("name", shared.name)
                .put("mime", shared.mime)
        }))
    }

    private fun copy(source: Uri, type: String?) {
        // Only what another app provides: a file path could name Paint's own files.
        if (source.scheme != "content") {
            Log.w(TAG, "ignored a shared ${source.scheme} address")
            return
        }

        runCatching {
            val id = UUID.randomUUID().toString()
            val file = File(folder.apply { mkdirs() }, id)
            val input = context.contentResolver.openInputStream(source) ?: error("nothing to read")
            input.use { from -> file.outputStream().use(from::copyTo) }
            val mime = context.contentResolver.getType(source) ?: type ?: "image/png"
            synchronized(files) {
                files[id] = SharedFile(file, nameOf(source), mime)
                waiting += id
            }
            main.post { bridge.emit("shared", JSONObject()) }
        }.onFailure { Log.e(TAG, "could not read a shared image", it) }
    }

    private fun nameOf(source: Uri): String =
        runCatching {
            context.contentResolver.query(source, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        }.getOrNull() ?: "Picture"

    private fun stream(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }

    private fun streams(intent: Intent): List<Uri> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
        }.orEmpty()

    companion object {
        private const val TAG = "PaintShell"

        /** Where the files are served. */
        const val PATH = "/shared/"
    }
}
