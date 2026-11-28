package com.soundgig.app

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class MainActivity : ComponentActivity() {
    private var webView: WebView? = null
    private var midiManager: MidiInputManager? = null
    private lateinit var banksDir: File
    private val ioExec = Executors.newSingleThreadExecutor()
    private val sfxExec = Executors.newSingleThreadExecutor()
    private val midiDeviceName = AtomicReference("No MIDI Device")
    private val midiActivityPulse = AtomicBoolean(false)

    // Latest-wins patch coalescing: rapid taps through presets skip stale intermediate loads
    private val pendingPatchJson = AtomicReference<String?>(null)
    private val patchWorkerScheduled = AtomicBoolean(false)

    // Native Android file picker bridge for WebView <input type="file"> (Media Player audio/video & .mkgig)
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = pendingFileCallback
        pendingFileCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode != RESULT_OK || result.data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val data = result.data!!
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }
        cb.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Full-screen immersive stage mode + keep screen awake
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.decorView.setBackgroundColor(Color.parseColor("#12141a"))
        WindowCompat.setDecorFitsSystemWindows(window, false)
        hideSystemBars()

        // Boot native Rust + Oboe AAudio Low-Latency engine first, then register bank IDs lazily
        NativeAudio.start()
        banksDir = NativeAudio.initBanksLazy(this)

        midiManager = MidiInputManager(
            context = this,
            onActivity = { midiActivityPulse.set(true) },
            onDeviceChanged = { name -> midiDeviceName.set(name) }
        ).also { it.start() }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val wv = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#12141a"))
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            overScrollMode = View.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = false
                allowContentAccess = true
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
                builtInZoomControls = false
                displayZoomControls = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    pendingFileCallback?.onReceiveValue(null)
                    pendingFileCallback = filePathCallback
                    return try {
                        val accept = fileChooserParams?.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()
                        val wantsMedia = accept.any {
                            it.contains("audio", ignoreCase = true) ||
                                it.contains("video", ignoreCase = true) ||
                                it.contains(".mp3", ignoreCase = true) ||
                                it.contains(".wav", ignoreCase = true) ||
                                it.contains(".flac", ignoreCase = true)
                        }
                        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                            if (wantsMedia) {
                                putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("audio/*", "video/*", "application/ogg"))
                            }
                            if (fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE || wantsMedia) {
                                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                            }
                        }
                        fileChooserLauncher.launch(intent)
                        true
                    } catch (e: Exception) {
                        pendingFileCallback?.onReceiveValue(null)
                        pendingFileCallback = null
                        false
                    }
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }

                @Deprecated("Deprecated in Java")
                override fun shouldInterceptRequest(view: WebView, url: String): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(Uri.parse(url))
                }
            }
            addJavascriptInterface(StudioJsBridge(), "__SOUNDGIG_ANDROID__")
        }

        webView = wv
        setContentView(wv)
        wv.loadUrl("https://appassets.androidplatform.net/assets/studio/index.html")
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    private fun hideSystemBars() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    override fun onStop() {
        super.onStop()
        // Release cold sample banks when backgrounded so MIUI / Android LMK never kills the launcher
        NativeAudio.panic()
        ioExec.execute { NativeAudio.trimCache(96) }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            ioExec.execute { NativeAudio.trimCache(128) }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        pendingPatchJson.set(null)
        midiManager?.stop()
        webView?.destroy()
        webView = null
        ioExec.shutdownNow()
        sfxExec.shutdownNow()
        // Safe stop: NativeAudio.stop() acquires exclusive mEngineLock before freeing Rust SgEngine
        NativeAudio.stop()
    }

    private fun scheduleLatestPatchLoad(payload: String) {
        pendingPatchJson.set(payload)
        if (patchWorkerScheduled.compareAndSet(false, true)) {
            ioExec.execute {
                try {
                    while (true) {
                        val next = pendingPatchJson.getAndSet(null) ?: break
                        // Lazy on-demand extract ONLY the 1-4 .sgig files needed by this patch (0ms once on disk)
                        val neededCsv = NativeAudio.resolveBanksForPatch(next)
                        val neededList = if (neededCsv.isNotEmpty()) neededCsv.split(',').filter { it.isNotBlank() } else emptyList()
                        for (bankId in neededList) {
                            // Abort early if user already tapped another patch
                            if (pendingPatchJson.get() != null) break
                            NativeAudio.ensureBankExtracted(applicationContext, banksDir, bankId, force = false)
                        }
                        if (pendingPatchJson.get() == null) {
                            val ok = NativeAudio.syncStudioPatch(next, banksDir.absolutePath)
                            // Self-heal: if any bank was corrupt/missing on disk, force re-extract and retry once
                            if (!ok && pendingPatchJson.get() == null && neededList.isNotEmpty()) {
                                for (bankId in neededList) {
                                    if (pendingPatchJson.get() != null) break
                                    NativeAudio.ensureBankExtracted(applicationContext, banksDir, bankId, force = true)
                                }
                                if (pendingPatchJson.get() == null) {
                                    NativeAudio.syncStudioPatch(next, banksDir.absolutePath)
                                }
                            }
                        }
                    }
                } finally {
                    patchWorkerScheduled.set(false)
                    if (pendingPatchJson.get() != null) {
                        pendingPatchJson.getAndSet(null)?.let { scheduleLatestPatchLoad(it) }
                    }
                }
            }
        }
    }

    private inner class StudioJsBridge {
        // Zero-JSON direct primitive JNI fast paths (eliminates JSON.stringify/JSONObject on keyboard swipes)
        @JavascriptInterface
        fun noteOn(note: Int, velocity: Int) {
            NativeAudio.noteOn(note, velocity)
        }

        @JavascriptInterface
        fun noteOff(note: Int) {
            NativeAudio.noteOff(note)
        }

        @JavascriptInterface
        fun sustain(down: Boolean) {
            NativeAudio.sustain(down)
        }

        @JavascriptInterface
        fun pitchBend(semitones: Float) {
            NativeAudio.pitchBend(semitones)
        }

        @JavascriptInterface
        fun modWheel(amount: Float) {
            NativeAudio.modWheel(amount)
        }

        @JavascriptInterface
        fun filterCutoff(scale: Float) {
            NativeAudio.filterCutoffScale(scale)
        }

        @JavascriptInterface
        fun invoke(cmd: String, argsJson: String?): String {
            val args = runCatching {
                if (argsJson.isNullOrBlank()) JSONObject() else JSONObject(argsJson)
            }.getOrElse { JSONObject() }

            return when (cmd) {
                // Ultra-low-latency direct JNI hot path (zero thread hop, <0.1ms)
                "sg_note_on" -> {
                    NativeAudio.noteOn(args.optInt("note", 60), args.optInt("velocity", 95))
                    "null"
                }
                "sg_note_off" -> {
                    NativeAudio.noteOff(args.optInt("note", 60))
                    "null"
                }
                "sg_sustain" -> {
                    NativeAudio.sustain(args.optBoolean("down", false))
                    "null"
                }
                "sg_sostenuto" -> {
                    NativeAudio.sostenuto(args.optBoolean("down", false))
                    "null"
                }
                "sg_soft_pedal" -> {
                    NativeAudio.softPedal(args.optBoolean("down", false))
                    "null"
                }
                "sg_pitch_bend" -> {
                    NativeAudio.pitchBend(args.optDouble("semitones", 0.0).toFloat())
                    "null"
                }
                "sg_mod_wheel" -> {
                    NativeAudio.modWheel(args.optDouble("amount", 0.0).toFloat())
                    "null"
                }
                "sg_expression" -> {
                    NativeAudio.expression(args.optDouble("amount", 1.0).toFloat())
                    "null"
                }
                "sg_filter_cutoff" -> {
                    NativeAudio.filterCutoffScale(args.optDouble("scale", 1.0).toFloat())
                    "null"
                }
                "sg_panic" -> {
                    NativeAudio.panic()
                    "null"
                }
                "sg_set_master_volume" -> {
                    NativeAudio.setMasterVolume(args.optDouble("gain", 0.92).toFloat())
                    "null"
                }
                "sg_set_drone" -> {
                    NativeAudio.setDrone(
                        args.optBoolean("enabled", false),
                        args.optInt("rootNote", 36),
                        args.optDouble("volume", 0.45).toFloat(),
                        args.optDouble("brightnessHz", 950.0).toFloat()
                    )
                    "null"
                }
                "sg_sync_fx" -> {
                    val fxObj = args.optJSONObject("fx")
                    if (fxObj != null) {
                        NativeAudio.setFxJson(fxObj.toString())
                    }
                    "null"
                }
                "sg_stop_bank_note" -> {
                    NativeAudio.stopBankNote(args.optInt("note", 60))
                    "null"
                }
                "sg_stop_one_shots" -> {
                    NativeAudio.stopOneShots()
                    "null"
                }
                "sg_show_window" -> "null"

                // Coalesced lazy on-demand patch switching (never stalls WebView UI thread)
                "sg_sync_patch" -> {
                    val payload = args.optJSONObject("payload")?.toString()
                    if (payload != null) {
                        scheduleLatestPatchLoad(payload)
                    }
                    "null"
                }
                "sg_play_bank_note" -> {
                    val inst = args.optString("inst", "")
                    val note = args.optInt("note", 60)
                    val vel = args.optInt("velocity", 110)
                    val gain = args.optDouble("gain", 1.0).toFloat()
                    if (inst.isNotEmpty()) {
                        sfxExec.execute {
                            val bankId = NativeAudio.resolveBankForInst(inst)
                            if (bankId.isNotEmpty()) {
                                NativeAudio.ensureBankExtracted(applicationContext, banksDir, bankId, force = false)
                            }
                            val ok = NativeAudio.playBankNote(inst, note, vel, gain, banksDir.absolutePath)
                            if (!ok && bankId.isNotEmpty()) {
                                NativeAudio.ensureBankExtracted(applicationContext, banksDir, bankId, force = true)
                                NativeAudio.playBankNote(inst, note, vel, gain, banksDir.absolutePath)
                            }
                        }
                    }
                    "null"
                }
                "sg_telemetry" -> {
                    val base = runCatching { JSONObject(NativeAudio.getTelemetryJson()) }
                        .getOrElse { JSONObject() }
                    val midiName = midiDeviceName.get()
                    val connected = midiName != "No MIDI Device" && midiName != "No MIDI"
                    base.put("midiDevice", midiName)
                    base.put("midiConnected", connected)
                    base.put("midiActivity", midiActivityPulse.getAndSet(false))
                    base.put("sustainEvent", -1)
                    base.put("programChange", -1)
                    base.put("loading", patchWorkerScheduled.get())
                    base.put("recording", false)
                    base.toString()
                }
                "sg_list_devices" -> {
                    val audioName = if (NativeAudio.isAAudio()) {
                        "Android Oboe AAudio (Low-Latency)"
                    } else {
                        "Android OpenSL ES"
                    }
                    val midiName = midiDeviceName.get()
                    val obj = JSONObject()
                    obj.put("audioDevices", org.json.JSONArray().put(audioName))
                    obj.put("currentAudioDevice", audioName)
                    obj.put("bufferFrames", NativeAudio.getBufferFrames())
                    val midiArr = org.json.JSONArray()
                    if (midiName != "No MIDI Device" && midiName != "No MIDI") {
                        midiArr.put(midiName)
                    }
                    obj.put("midiPorts", midiArr)
                    obj.put("currentMidiPort", midiName)
                    obj.toString()
                }
                "sg_set_audio_device" -> invoke("sg_list_devices", null)
                "sg_set_midi_device" -> {
                    midiManager?.stop()
                    midiManager?.start()
                    JSONObject.quote(midiDeviceName.get())
                }
                else -> "null"
            }
        }
    }
}
