package studio.openlabanda.app

import android.Manifest.permission.RECORD_AUDIO
import android.app.Activity
import android.app.AlertDialog
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.content.pm.ServiceInfo.*
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.*
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.view.*
import android.webkit.URLUtil
import android.widget.*
import org.json.JSONObject
import org.mozilla.geckoview.*
import org.mozilla.geckoview.GeckoSession.*
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.*
import org.mozilla.geckoview.GeckoSession.PromptDelegate.*
import java.io.File
import java.nio.file.Files
import kotlin.concurrent.thread

private val home = BuildConfig.STUDIO
private val band = BuildConfig.BAND
private fun String.at(origin: String) = this == origin || startsWith("$origin/")
private fun auth(url: String) = listOf("accounts.google.com", "appleid.apple.com", "account.apple.com",
    "www.facebook.com", "m.facebook.com", "openlabanda-studio.firebaseapp.com").any { url.at("https://$it") }

class Studio : Activity(), NavigationDelegate, ContentDelegate, PermissionDelegate,
    WebExtension.MessageDelegate, WebExtension.PortDelegate {

    companion object {
        private var engine: GeckoRuntime? = null
        private var requestCode = 3
    }
    private val dialogs = mutableSetOf<AlertDialog>()
    private var loadFailure: AlertDialog? = null

    fun display(dialog: AlertDialog, dismissed: () -> Unit = {}) {
        dialogs.add(dialog)
        dialog.setOnDismissListener { dialogs.remove(dialog); dismissed() }
        dialog.show()
    }

    private fun retryStart() {
        if (!isDestroyed) display(AlertDialog.Builder(this)
            .setMessage("The studio could not start. Check the space left on your phone.")
            .setPositiveButton("Try again") { _, _ -> recreate() }.setCancelable(false).create())
    }
    private lateinit var view: GeckoView
    private lateinit var bar: LinearLayout
    private lateinit var location: TextView
    private val studio = GeckoSession()
    private var library: GeckoSession? = null
    private val popups = mutableListOf<GeckoSession>()
    private val addresses = mutableMapOf<GeckoSession, String>()
    private var port: WebExtension.Port? = null
    private var types = 0
    private var limited = false
    private var replacing = false
    private val failures = mutableListOf<Long>()
    private var bringing: Boolean
        get() = saved.getBoolean("bringing", false)
        set(value) {
            saved.edit().putBoolean("bringing", value).apply()
            updateBar()
        }
    private val service by lazy { Intent(this, SessionService::class.java) }
    private val saved by lazy { getPreferences(MODE_PRIVATE) }
    private val picked by lazy { File(cacheDir, "picked") }
    private fun tell(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val dark = 0xff171412.toInt()
        window.isNavigationBarContrastEnforced = false
        window.isStatusBarContrastEnforced = false
        window.statusBarColor = dark
        window.navigationBarColor = dark
        val root = LinearLayout(this).apply {
            setBackgroundColor(dark)
            orientation = LinearLayout.VERTICAL
            setOnApplyWindowInsetsListener { v, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val edge = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                    v.setPadding(edge.left, edge.top, edge.right, edge.bottom)
                    WindowInsets.CONSUMED
                } else insets
            }
        }
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false)
        bar = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            addView(Button(context).apply {
                isAllCaps = false
                text = "Back to the studio"
                minimumHeight = (48 * resources.displayMetrics.density).toInt()
                setOnClickListener { show(studio) }
            })
            location = TextView(context).apply { textSize = 13f; textDirection = View.TEXT_DIRECTION_LTR }
            addView(location, LinearLayout.LayoutParams(0, -2, 1f))
        }
        root.addView(bar)
        view = GeckoView(this)
        root.addView(view, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 33) onBackInvokedDispatcher.registerOnBackInvokedCallback(0) { back() }
        if (Build.VERSION.SDK_INT >= 33 && !saved.contains("notifications")) {
            saved.edit().putBoolean("notifications", true).apply()
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 3)
        }
        SessionService.timedOut = {
            limited = true
            bringing = false
            work(0)
            port?.postMessage(JSONObject().put("action", "timeout"))
            tell("Android paused background work. Open the studio to continue.")
        }

        val runtime = try {
            engine ?: startEngine().also { engine = it }
        } catch (e: Exception) {
            android.util.Log.e("Studio", "Could not start Gecko", e)
            return retryStart()
        }
        val extensions = runtime.webExtensionController
        extensions.ensureBuiltIn("resource://android/assets/exporter/", "exporter@openlabanda").then {
            extensions.ensureBuiltIn("resource://android/assets/bridge/", "bridge@openlabanda")
        }.accept({ extension ->
            if (!isDestroyed && extension != null) {
                configure(studio)
                studio.webExtensionController.setMessageDelegate(extension, this, "studio")
                openStudio(if (state == null) link(intent) else null)
            }
        }, { error ->
            android.util.Log.e("Studio", "Could not load extensions", error)
            retryStart()
        })
    }

    private fun startEngine(): GeckoRuntime {
        picked.deleteRecursively()
        val settings = GeckoRuntimeSettings.Builder().crashHandler(null).consoleOutput(BuildConfig.DEBUG)
        if (!BuildConfig.DEBUG) settings.allowInsecureConnections(GeckoRuntimeSettings.HTTPS_ONLY)
        val prefs = File(filesDir, "studio.yaml")
        val content = """prefs:
  datareporting.healthreport.uploadEnabled: false
  datareporting.policy.dataSubmissionEnabled: false
  toolkit.telemetry.enabled: false
  toolkit.telemetry.unified: false
  toolkit.telemetry.archive.enabled: false
  toolkit.telemetry.server: ""
  browser.crashReports.unsubmittedCheck.autoSubmit2: false
"""
        try {
            if (!prefs.exists() || prefs.readText() != content) prefs.writeText(content)
            settings.configFilePath(prefs.path)
        } catch (e: java.io.IOException) {
            android.util.Log.w("Studio", "Could not save browser preferences", e)
        }
        return GeckoRuntime.create(applicationContext, settings.build()).also { it.notifyTelemetryPrefChanged(false) }
    }

    private fun openStudio(link: String? = null) {
        studio.open(checkNotNull(engine))
        show(studio)
        studio.loadUri(link ?: saved.getString("page", null)?.takeIf { it.at(home) } ?: "$home/")
    }

    override fun onKill(session: GeckoSession) = onCrash(session)

    override fun onCrash(session: GeckoSession) {
        if (isDestroyed) return
        if (session !== studio && session !== library) {
            onCloseRequest(session)
            return
        }
        // A closed Gecko window loses its opener. Only the studio can create the replacement.
        if (view.session === session) view.releaseSession()
        if (session === studio) {
            port = null
            work(0)
            library?.let { onCloseRequest(it) }
        } else {
            onCloseRequest(session)
            if (!bringing) return
        }
        fun retry() {
            if (session === studio) openStudio()
            else {
                replacing = true
                port?.postMessage(JSONObject().put("action", "resume"))
            }
        }
        val now = SystemClock.elapsedRealtime()
        failures.removeAll { now - it > 60000 }
        failures.add(now)
        if (failures.size < 3) return retry()
        work(0)
        display(AlertDialog.Builder(this).setMessage("The page keeps closing. Your saved songs are still here.")
            .setCancelable(false).setPositiveButton("Try again") { _, _ ->
                failures.clear()
                retry()
            }.create())
    }

    private fun link(intent: Intent) = intent.dataString?.takeIf { intent.action == Intent.ACTION_VIEW && it.at(home) }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (studio.isOpen) {
            show(studio)
            link(intent)?.let { studio.loadUri(it) }
        }
    }

    private fun configure(session: GeckoSession) {
        session.navigationDelegate = this
        session.contentDelegate = this
        session.promptDelegate = PagePrompts(this)
        if (session === studio) session.permissionDelegate = this
    }

    private fun show(session: GeckoSession) {
        if (!session.isOpen) return
        if (session !== view.session) {
            view.releaseSession()
            view.setSession(session)
            view.requestFocus()
        }
        bar.visibility = if (session === studio) View.GONE else View.VISIBLE
        updateBar()
        keepRunning()
    }

    private fun updateBar() {
        val page = view.session
        location.text = if (page === library && bringing) "BandLab\nMoving songs" else addresses[page]
    }

    private fun keepRunning() {
        for (page in listOfNotNull(studio, library)) {
            if (page.isOpen) page.setActive(types != 0 || !isStopped && (page === view.session || view.session === library))
        }
    }

    private var isStopped = false
    override fun onStop() {
        super.onStop()
        isStopped = true
        port?.postMessage(JSONObject().put("action", "stopped"))
        view.post { keepRunning() }
    }

    override fun onStart() {
        super.onStart()
        isStopped = false
        limited = false
        keepRunning()
        port?.postMessage(JSONObject().put("action", "started"))
    }

    private val idle = Runnable { work(0) }
    private fun work(next: Int) {
        view.removeCallbacks(idle)
        if (next == types || limited && next != 0) return
        types = next
        if (next == 0) stopService(service)
        else try {
            startForegroundService(service.putExtra("types", next))
        } catch (_: IllegalStateException) {
            SessionService.timedOut?.invoke()
        }
        keepRunning()
    }

    override fun onConnect(connection: WebExtension.Port) {
        val from = connection.sender
        if (from.session !== studio || !from.isTopLevel || !from.url.at(home) || connection.name != "studio") return
        port = connection
        connection.setDelegate(this)
    }

    override fun onDisconnect(connection: WebExtension.Port) {
        if (connection === port) {
            port = null
            work(0)
        }
    }

    override fun onPortMessage(message: Any, connection: WebExtension.Port) {
        if (port !== connection || message !is JSONObject || message.length() != 1) return
        when (message.opt("action")) {
            "ready" -> {
                loadFailure?.dismiss()
                if (isStopped) connection.postMessage(JSONObject().put("action", "stopped"))
                if (bringing) connection.postMessage(JSONObject().put("action", "resume"))
            }
            "bringing" -> bringing = true
            "finished" -> if (!replacing) bringing = false
            "home" -> show(studio)
            "band" -> library?.let { show(it) }
            "background" -> if (view.session === studio) moveTaskToBack(true)
            // The upload queue goes idle briefly between songs. Android may reject a background restart.
            "00" -> if (types == FOREGROUND_SERVICE_TYPE_DATA_SYNC) view.postDelayed(idle, 2000) else work(0)
            "01" -> work(FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            "10" -> work(FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            "11" -> work(FOREGROUND_SERVICE_TYPE_DATA_SYNC or FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        }
    }

    override fun onSubframeLoadRequest(session: GeckoSession, request: NavigationDelegate.LoadRequest) =
        if (!BuildConfig.DEBUG && request.uri.startsWith("http:", ignoreCase = true)) GeckoResult.deny() else null

    override fun onLoadRequest(session: GeckoSession, request: NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny> {
        val url = request.uri
        val new = request.target == NavigationDelegate.TARGET_WINDOW_NEW
        if (url == "about:blank" || url.startsWith("blob:$home/") && session === studio ||
            url.at(home) && (session !== library || new) ||
            url.at(band) && (session !== studio || new) ||
            auth(url) && (session !== studio || new)) return GeckoResult.allow()
        if ((url.startsWith("https://") || url.startsWith("http://")) && request.hasUserGesture) {
            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)) }
            catch (_: android.content.ActivityNotFoundException) { tell("No browser found.") }
        }
        return GeckoResult.deny()
    }

    override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
        if (popups.size >= 4) return null
        val next = GeckoSession()
        configure(next)
        if (session === studio && uri.at(band)) {
            library?.let { addresses.remove(it); it.close() }
            replacing = false
            library = next
        } else popups.add(next)
        // Gecko must open a new window itself to retain window.opener.
        // onLocationChange attaches the view once the new session is open.
        return GeckoResult.fromValue(next)
    }

    override fun onLocationChange(session: GeckoSession, url: String?, perms: List<ContentPermission>, hasUserGesture: Boolean) {
        if (url == null) return
        if (session === studio && url.at(home)) {
            val page = if (url.startsWith("$home/#song/") || url.startsWith("$home/#band/")) url else "$home/"
            saved.edit().putString("page", page).apply()
        }
        val first = session !in addresses
        addresses[session] = Uri.parse(url).host ?: ""
        if (first && session !== studio) show(session)
        if (session === view.session) updateBar()
    }

    override fun onLoadError(session: GeckoSession, uri: String?, error: WebRequestError): GeckoResult<String>? {
        if (session === studio && uri?.at(home) == true && !isDestroyed && loadFailure == null) {
            val offline = error.category == WebRequestError.ERROR_CATEGORY_NETWORK || error.code == WebRequestError.ERROR_UNKNOWN_HOST
            val dialog = AlertDialog.Builder(this)
                .setMessage(if (offline) "No connection. Your songs need it once to get started." else "The studio could not open this page.")
                .setPositiveButton("Try again") { _, _ -> studio.loadUri(uri) }.setCancelable(false).create()
            loadFailure = dialog
            val network = getSystemService(ConnectivityManager::class.java)
            val callback = object : ConnectivityManager.NetworkCallback() {
                var previous = network.activeNetwork
                override fun onLost(lost: Network) { previous = null }
                override fun onAvailable(current: Network) {
                    if (current != previous && dialog.isShowing && studio.isOpen && !isDestroyed) {
                        dialog.dismiss()
                        studio.loadUri(uri)
                    }
                }
            }
            if (offline) network.registerDefaultNetworkCallback(callback, Handler(mainLooper))
            display(dialog) {
                if (offline) network.unregisterNetworkCallback(callback)
                loadFailure = null
            }
        }
        if (session === library && bringing && uri?.at(band) == true) {
            view.post {
                if (session === library && !isDestroyed) {
                    onCloseRequest(session)
                    bringing = false
                    port?.postMessage(JSONObject().put("action", "lost"))
                }
            }
        }
        return null
    }

    override fun onCloseRequest(session: GeckoSession) {
        if (session === studio) return
        if (session === library) library = null
        popups.remove(session)
        addresses.remove(session)
        if (view.session === session) show(popups.lastOrNull() ?: library ?: studio)
        if (session.isOpen) session.close()
    }

    private fun back() {
        val current = view.session
        when {
            current in popups -> onCloseRequest(current!!)
            current !== studio -> show(studio)
            port != null -> port?.postMessage(JSONObject().put("action", "back"))
            else -> moveTaskToBack(true)
        }
    }

    override fun onBackPressed() = back()

    override fun onDestroy() {
        port = null
        SessionService.timedOut = null
        microphone?.reject()
        microphone = null
        files?.invoke(null)
        files = null
        dialogs.toList().forEach { it.dismiss() }
        work(0)
        view.releaseSession()
        (popups + listOfNotNull(library, studio)).forEach { if (it.isOpen) it.close() }
        super.onDestroy()
    }

    override fun onContentPermissionRequest(session: GeckoSession, perm: ContentPermission): GeckoResult<Int> {
        val allow = session === studio && perm.uri.at(home) && perm.permission in listOf(
            PermissionDelegate.PERMISSION_PERSISTENT_STORAGE, PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE,
            PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE)
        return GeckoResult.fromValue(if (allow) ContentPermission.VALUE_ALLOW else ContentPermission.VALUE_DENY)
    }

    private var microphone: Callback? = null
    private var micRequest = 0
    override fun onAndroidPermissionsRequest(session: GeckoSession, permissions: Array<out String>?, callback: Callback) {
        if (session !== studio || permissions?.singleOrNull() != RECORD_AUDIO || microphone != null) callback.reject()
        else if (checkSelfPermission(RECORD_AUDIO) == PERMISSION_GRANTED) callback.grant()
        else {
            microphone = callback
            micRequest = ++requestCode
            requestPermissions(arrayOf(RECORD_AUDIO), micRequest)
        }
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        if (code != micRequest) return
        val callback = microphone ?: return
        microphone = null
        if (results.singleOrNull() == PERMISSION_GRANTED) callback.grant() else callback.reject()
    }

    override fun onMediaPermissionRequest(session: GeckoSession, uri: String, video: Array<out MediaSource>?,
                                          audio: Array<out MediaSource>?, callback: MediaCallback) {
        val mic = audio?.firstOrNull()
        if (session === studio && uri.at(home) && video.isNullOrEmpty() && mic != null) callback.grant(null, mic)
        else callback.reject()
    }

    private var fileRequest = 0
    private var files: ((Intent?) -> Unit)? = null
    fun visibleHost(session: GeckoSession) = addresses[session]?.takeIf { session === view.session && !isDestroyed }
    fun resuming(session: GeckoSession, url: String) = session === studio && bringing && url.at(band)

    fun pick(session: GeckoSession, prompt: FilePrompt): GeckoResult<PromptResponse>? {
        if (session !== studio || files != null) return null
        val result = GeckoResult<PromptResponse>()
        val multiple = prompt.type == FilePrompt.Type.MULTIPLE
        fileRequest = ++requestCode
        prompt.setDelegate(object : PromptInstanceDelegate {
            override fun onPromptDismiss(prompt: BasePrompt) {
                if (!prompt.isComplete) files?.invoke(null)
            }
        })
        files = { data ->
            val uris = data?.clipData?.let { clip -> (0 until clip.itemCount).map { clip.getItemAt(it).uri } }
                ?: listOfNotNull(data?.data)
            if (uris.isEmpty() || !multiple && uris.size != 1) {
                files = null
                if (!prompt.isComplete) result.complete(prompt.dismiss())
            } else thread {
                // Gecko needs filesystem paths. A document grant only gives us a readable stream.
                val copies = runCatching { uris.map { copyDocument(it) }.toTypedArray() }.getOrNull()
                runOnUiThread {
                    if (prompt.isComplete || isDestroyed) return@runOnUiThread
                    files = null
                    if (copies == null) tell("Could not read those files. Check the space left and try again.")
                    result.complete(if (copies == null) prompt.dismiss() else prompt.confirm(this, copies))
                }
            }
        }
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple), fileRequest)
        return result
    }

    private fun copyDocument(uri: Uri): Uri {
        require(uri.scheme == "content")
        val column = OpenableColumns.DISPLAY_NAME
        val name = contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: "sound"
        require(name.isNotBlank() && name != "." && name != ".." && name == File(name).name)
        picked.mkdirs()
        val file = File(Files.createTempDirectory(picked.toPath(), "file").toFile(), name)
        checkNotNull(contentResolver.openInputStream(uri)).use { input ->
            file.outputStream().use { input.copyTo(it) }
        }
        return Uri.fromFile(file)
    }

    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        if (code == fileRequest) {
            fileRequest = 0
            files?.invoke(data.takeIf { result == RESULT_OK })
        }
    }

    override fun onExternalResponse(session: GeckoSession, response: WebResponse) {
        val stream = response.body ?: return
        if (session !== studio || !response.uri.startsWith("blob:$home/")) {
            stream.close()
            return
        }
        val name = URLUtil.guessFileName(response.uri, response.headers["Content-Disposition"], response.headers["Content-Type"])
        thread {
            var pending: Uri? = null
            try {
                stream.use {
                    val row = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, File(name).name)
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = checkNotNull(contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, row))
                    pending = uri
                    checkNotNull(contentResolver.openOutputStream(uri)).use { file -> it.copyTo(file) }
                    row.put(MediaStore.Downloads.IS_PENDING, 0)
                    check(contentResolver.update(uri, row, null, null) == 1)
                }
                runOnUiThread { tell("Saved $name in Downloads.") }
            } catch (_: Exception) {
                pending?.let { runCatching { contentResolver.delete(it, null, null) } }
                runOnUiThread { tell("Could not save in Downloads. Check the space left and try again.") }
            }
        }
    }
}
