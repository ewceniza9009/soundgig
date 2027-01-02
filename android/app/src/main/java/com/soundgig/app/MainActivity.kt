package com.soundgig.app

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.widget.Toast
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
    companion object {
        internal const val TRUSTED_ASSET_HOST = "appassets.androidplatform.net"
        internal const val TRUSTED_ORIGIN = "https://$TRUSTED_ASSET_HOST"
        internal const val TRUSTED_STUDIO_PREFIX = "$TRUSTED_ORIGIN/assets/studio/"
        internal const val TRUSTED_ASSETS_PREFIX = "$TRUSTED_ORIGIN/assets/"
        internal const val MAX_PATCH_JSON_LEN = 262_144
        internal const val MAX_BRIDGE_ARGS_LEN = MAX_PATCH_JSON_LEN + 1024
        internal const val MAX_FX_JSON_LEN = 65_536
        // The backup body is capped at 2 MiB natively. JSON escaping can expand it
        // several times while it crosses the WebView bridge.
        internal const val MAX_SYNC_JSON_LEN = 12 * 1024 * 1024 + 1024
        internal const val MAX_INST_NAME_LEN = 128
        internal const val AUTO_AUDIO_ROUTE_LABEL = "Auto (Follow Active Output)"
        internal const val AUDIO_PREFS_NAME = "soundgig_audio_prefs"
        internal const val PREF_OBOE_BURST_MODE = "oboe_burst_mode"

        internal fun sanitizeBurstMode(raw: Int): Int = if (raw in 0..3) raw else 0

        internal fun pickPreferredSampleRate(rates: IntArray?): Int {
            if (rates == null || rates.isEmpty()) return 0
            if (48000 in rates) return 48000
            if (44100 in rates) return 44100
            if (96000 in rates) return 96000
            return rates.firstOrNull { it in 8000..192000 } ?: 0
        }

        internal fun externalRoutePriority(deviceType: Int): Int = when (deviceType) {
            android.media.AudioDeviceInfo.TYPE_USB_DEVICE,
            android.media.AudioDeviceInfo.TYPE_USB_HEADSET -> 3
            android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> 2
            android.media.AudioDeviceInfo.TYPE_LINE_ANALOG,
            android.media.AudioDeviceInfo.TYPE_LINE_DIGITAL,
            android.media.AudioDeviceInfo.TYPE_HDMI -> 1
            else -> 0
        }

        internal fun isSelectableAudioSinkType(deviceType: Int): Boolean =
            externalRoutePriority(deviceType) > 0 ||
                deviceType == android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER

        internal fun shortAudioRouteName(deviceType: Int): String = when (deviceType) {
            android.media.AudioDeviceInfo.TYPE_USB_DEVICE,
            android.media.AudioDeviceInfo.TYPE_USB_HEADSET -> "USB DAC"
            android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "Wired Headphones"
            android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Wired Headset"
            android.media.AudioDeviceInfo.TYPE_LINE_ANALOG,
            android.media.AudioDeviceInfo.TYPE_LINE_DIGITAL -> "Line Out"
            android.media.AudioDeviceInfo.TYPE_HDMI -> "HDMI Audio"
            android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Built-in Speaker"
            else -> "Audio Output"
        }

        internal fun resolveActiveAudioRouteName(
            streamDeviceId: Int,
            outputTypesById: Map<Int, Int>
        ): String? {
            if (streamDeviceId > 0) {
                val activeType = outputTypesById[streamDeviceId]
                if (activeType != null) return shortAudioRouteName(activeType)
            }
            val hasExternal = outputTypesById.values.any { externalRoutePriority(it) > 0 }
            if (!hasExternal && outputTypesById.values.any {
                    it == android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                }
            ) {
                return "Built-in Speaker"
            }
            return null
        }

        internal fun formatAudioRouteLabel(deviceType: Int, productName: String?, id: Int): String {
            val clean = productName?.trim()?.replace(Regex("\\s+"), " ") ?: ""
            val base = when (deviceType) {
                android.media.AudioDeviceInfo.TYPE_USB_DEVICE,
                android.media.AudioDeviceInfo.TYPE_USB_HEADSET ->
                    if (clean.isNotEmpty()) "USB DAC: $clean" else "USB DAC"
                android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "Wired Headphones"
                android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Wired Headset"
                android.media.AudioDeviceInfo.TYPE_LINE_ANALOG,
                android.media.AudioDeviceInfo.TYPE_LINE_DIGITAL ->
                    if (clean.isNotEmpty()) "Line Out: $clean" else "Line Out"
                android.media.AudioDeviceInfo.TYPE_HDMI -> "HDMI Audio"
                android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Built-in Speaker"
                else -> clean.ifEmpty { "Audio Output" }
            }
            return "$base (#$id)"
        }

        internal fun parseRouteDeviceId(option: String?): Int {
            if (option.isNullOrBlank()) return 0
            val match = Regex("""\(#(\d+)\)\s*$""").find(option.trim()) ?: return 0
            return match.groupValues[1].toIntOrNull()?.takeIf { it > 0 } ?: 0
        }

        internal val ALLOWED_COMMANDS = setOf(
            "sg_note_on",
            "sg_note_off",
            "sg_sustain",
            "sg_sostenuto",
            "sg_soft_pedal",
            "sg_pitch_bend",
            "sg_mod_wheel",
            "sg_expression",
            "sg_filter_cutoff",
            "sg_panic",
            "sg_set_master_volume",
            "sg_set_drone",
            "sg_set_speaker_relief",
            "sg_set_performance",
            "sg_set_arp",
            "sg_set_cue_routing",
            "sg_recorder_toggle",
            "sg_share_recording",
            "sg_sync_fx",
            "sg_stop_bank_note",
            "sg_stop_one_shots",
            "sg_show_window",
            "sg_sync_patch",
            "sg_play_bank_note",
            "sg_telemetry",
            "sg_list_devices",
            "sg_set_audio_device",
            "sg_set_midi_device",
            "sg_trim_cache",
            "sg_media_playback_state",
            "sg_set_orientation_mode",
            "sg_soundbank_status",
            "sg_download_soundbank_pack",
            "sg_list_user_banks",
            "sg_pick_user_sound",
            "sg_import_user_sound",
            "sg_delete_user_bank",
            "get_machine_code",
            "get_entitlement",
            "import_license_code",
            "clear_license",
            "sg_sync_server_start",
            "sg_sync_server_stop",
            "sg_sync_server_status",
            "sg_sync_server_set_backup",
            "sg_sync_server_take_pending",
            "sg_sync_peer_pair",
            "sg_sync_peer_fetch",
            "sg_sync_peer_send",
            "sg_ai_chat_completion",
            "sg_export_file"
        )

        internal const val NVIDIA_CHAT_COMPLETIONS_URL =
            "https://integrate.api.nvidia.com/v1/chat/completions"

        internal fun isValidAiModelId(model: String): Boolean =
            model.length in 2..120 &&
                !model.contains("..") &&
                model.all { it.isLetterOrDigit() || it in "._/-" }

        internal fun isValidAiApiKey(apiKey: String): Boolean =
            apiKey.isNotBlank() &&
                apiKey.length <= 256 &&
                !apiKey.contains('\r') &&
                !apiKey.contains('\n') &&
                !apiKey.contains('\u0000')

        private fun hasUnsafeUrlTraversal(url: String): Boolean {
            val lowerFull = url.lowercase()
            if (url.contains('\u0000') || lowerFull.contains("%00")) return true
            val pathPart = url.substringBefore('?').substringBefore('#')
            if (pathPart.contains("..") || pathPart.contains('\\')) return true
            val lowerPath = pathPart.lowercase()
            return lowerPath.contains("%2e") ||
                lowerPath.contains("%2f") ||
                lowerPath.contains("%5c")
        }

        internal fun isTrustedStudioOrigin(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            if (hasUnsafeUrlTraversal(url)) return false
            return url.startsWith(TRUSTED_STUDIO_PREFIX)
        }

        internal fun isTrustedAssetUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            if (hasUnsafeUrlTraversal(url)) return false
            return url.startsWith(TRUSTED_ASSETS_PREFIX)
        }

        internal fun isAllowedGeminiApiUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            if (hasUnsafeUrlTraversal(url)) return false
            return url.startsWith("https://generativelanguage.googleapis.com/v1beta/models/")
        }

        internal fun isAllowedLyricsUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            if (hasUnsafeUrlTraversal(url)) return false
            return url.startsWith("https://lrclib.net/api/")
        }

        internal fun isAllowedSoundbankUrl(url: String?): Boolean {
            if (url.isNullOrBlank()) return false
            if (hasUnsafeUrlTraversal(url)) return false
            val lowerUrl = url.lowercase()
            return lowerUrl.startsWith("https://github.com/ewceniza9009/soundgig/releases/download/") ||
                lowerUrl.startsWith("https://objects.githubusercontent.com/") ||
                lowerUrl.startsWith("https://release-assets.githubusercontent.com/") ||
                lowerUrl.startsWith("https://github-releases.githubusercontent.com/")
        }

        internal fun resolveAllowedSoundbankRedirect(fromUrl: String, locationHeader: String?): String? {
            if (locationHeader.isNullOrBlank()) return null
            val resolved = try {
                java.net.URI(fromUrl).resolve(locationHeader.trim()).toString()
            } catch (_: Exception) {
                return null
            }
            return if (isAllowedSoundbankUrl(resolved)) resolved else null
        }

        internal fun isValidSha256Hex(sha256: String): Boolean =
            sha256.length == 64 && sha256.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

        /**
         * MIDI unity (root) note from a WAV `smpl` chunk, or null when absent/unset.
         * Walks chunk headers only (never loads sample data into memory).
         */
        internal fun wavUnityNote(file: File): Int? {
            return try {
                java.io.RandomAccessFile(file, "r").use { raf ->
                    val len = raf.length()
                    if (len < 12) return@use null
                    val hdr = ByteArray(12)
                    raf.readFully(hdr)
                    if (String(hdr, 0, 4, Charsets.US_ASCII) != "RIFF" ||
                        String(hdr, 8, 4, Charsets.US_ASCII) != "WAVE"
                    ) {
                        return@use null
                    }
                    val chunkHdr = ByteArray(8)
                    var pos = 12L
                    while (pos + 8 <= len) {
                        raf.seek(pos)
                        raf.readFully(chunkHdr)
                        val id = String(chunkHdr, 0, 4, Charsets.US_ASCII)
                        val size = java.nio.ByteBuffer.wrap(chunkHdr, 4, 4)
                            .order(java.nio.ByteOrder.LITTLE_ENDIAN).int.toLong() and 0xFFFFFFFFL
                        if (id == "smpl") {
                            if (size < 36 || pos + 8 + 36 > len) return@use null
                            val body = ByteArray(36)
                            raf.readFully(body)
                            val unity = java.nio.ByteBuffer.wrap(body, 12, 4)
                                .order(java.nio.ByteOrder.LITTLE_ENDIAN).int
                            return@use if (unity in 1..127) unity else null
                        }
                        pos += 8L + size + (size and 1L)
                    }
                    null
                }
            } catch (_: Exception) {
                null
            }
        }

        internal fun isAllowedCommand(cmd: String?): Boolean =
            cmd != null && cmd in ALLOWED_COMMANDS

        internal fun isArgsSizeAllowed(argsJson: String?, cmd: String? = null): Boolean =
            argsJson == null || argsJson.length <= if (
                cmd == "sg_sync_server_set_backup" ||
                cmd == "sg_sync_peer_send" ||
                cmd == "sg_export_file"
            ) MAX_SYNC_JSON_LEN else MAX_BRIDGE_ARGS_LEN

        internal fun isValidExportFilename(name: String): Boolean =
            name.isNotBlank() &&
                name.length <= 120 &&
                !name.contains('/') &&
                !name.contains('\\') &&
                !name.contains("..") &&
                name.all { it.code in 32..126 && it !in ":*?\"<>|" }

        internal fun isPatchPayloadSizeAllowed(payload: String?): Boolean =
            payload != null && payload.length <= MAX_PATCH_JSON_LEN

        internal fun isFxPayloadSizeAllowed(fxStr: String?): Boolean =
            fxStr != null && fxStr.length <= MAX_FX_JSON_LEN

        internal fun parseScaleIndex(scale: String?): Int =
            when (scale?.lowercase()?.trim()) {
                "major" -> 1
                "minor", "naturalminor", "natural_minor" -> 2
                "dorian" -> 3
                "mixolydian" -> 4
                "pentatonic", "pentatonicmajor", "pentatonic_major" -> 5
                "pentatonicminor", "pentatonic_minor" -> 6
                "blues" -> 7
                "harmonicminor", "harmonic_minor" -> 8
                else -> 0
            }

        internal fun parseVelCurveIndex(velCurve: String?): Int =
            when (velCurve?.lowercase()?.trim()) {
                "soft", "easy" -> 1
                "hard", "heavy", "punch" -> 2
                "fixed", "fixed100" -> 3
                "exponential", "exp" -> 4
                else -> 0
            }

        internal fun parseArpPatternIndex(pattern: String?): Int =
            when (pattern?.lowercase()?.trim()) {
                "down" -> 1
                "up_down", "up/down", "updown" -> 2
                "random" -> 3
                "chord_strum", "strum" -> 4
                "gospel_roll", "gospel" -> 5
                else -> 0
            }

        internal fun parseArpDivisionIndex(division: String?): Int =
            when (division?.lowercase()?.trim()) {
                "1/4", "quarter" -> 0
                "1/16", "sixteenth" -> 2
                "1/8t", "triplet", "eighth_triplet" -> 3
                "1/16t", "sixteenth_triplet" -> 4
                "gospel_swing", "swing" -> 5
                else -> 1
            }

        internal fun formatSyncFxResult(fxStr: String?, applied: Boolean): String {
            if (!isFxPayloadSizeAllowed(fxStr)) {
                return """{"ok":false,"error":"invalid_or_oversized_fx_payload"}"""
            }
            return if (applied) {
                """{"ok":true}"""
            } else {
                """{"ok":false,"error":"native_set_fx_rejected"}"""
            }
        }

        internal fun hasLayerSplitBounds(keyLow: Int, keyHigh: Int, velLow: Int, velHigh: Int): Boolean =
            keyLow > 0 || keyHigh < 127 || velLow > 1 || velHigh < 127

        internal fun parseOrientationMode(mode: String?): Int =
            when (mode?.lowercase()?.trim()) {
                "auto", "portrait_allowed", "full_user" ->
                    android.content.pm.ActivityInfo.SCREEN_ORIENTATION_FULL_USER
                else ->
                    android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }

        internal fun formatSyncPatchResult(ok: Boolean, error: String? = null): String {
            return if (ok) {
                """{"ok":true}"""
            } else {
                val safeError = (error ?: "patch_sync_rejected").replace("\"", "")
                """{"ok":false,"error":"$safeError"}"""
            }
        }

        internal fun shouldPauseAudioOnBackground(
            hasFilePicker: Boolean,
            mediaPlaying: Boolean,
            recordingActive: Boolean
        ): Boolean = !hasFilePicker && !mediaPlaying && !recordingActive

        internal fun clampNote(n: Int): Int = n.coerceIn(0, 127)

        internal fun clampVelocity(v: Int): Int = v.coerceIn(0, 127)

        internal fun clampFinite(v: Float, lo: Float, hi: Float, fallback: Float): Float =
            if (v.isFinite()) v.coerceIn(lo, hi) else fallback

        internal fun sanitizeInstName(raw: String?): String =
            raw?.take(MAX_INST_NAME_LEN) ?: ""

        internal fun validateBridgeRequest(
            originTrusted: Boolean,
            bridgeActive: Boolean,
            cmd: String?,
            argsJson: String?
        ): Boolean = originTrusted && bridgeActive && isAllowedCommand(cmd) && isArgsSizeAllowed(argsJson, cmd)

        internal fun extractEntitlementFeatures(entitlementJson: String?): Set<String> {
            if (entitlementJson.isNullOrBlank()) return emptySet()
            val match = Regex(""""features"\s*:\s*\[([^\]]*)]""").find(entitlementJson) ?: return emptySet()
            return Regex(""""([A-Za-z0-9_]+)"""").findAll(match.groupValues[1])
                .map { it.groupValues[1] }
                .toSet()
        }

        internal fun isCustomOrUserInstrument(inst: String?): Boolean {
            val lower = inst?.trim()?.lowercase() ?: return false
            return lower.contains("custom") || lower.startsWith("user_")
        }

        internal fun isFeatureAllowedByEntitlement(feature: String, entitlementJson: String?): Boolean =
            feature in extractEntitlementFeatures(entitlementJson)

        internal fun isMonotonicSeqUpdate(
            seq: Long,
            lastSeq: java.util.concurrent.atomic.AtomicLong
        ): Boolean {
            if (seq <= 0L) return true
            while (true) {
                val prev = lastSeq.get()
                if (seq <= prev) return false
                if (lastSeq.compareAndSet(prev, seq)) return true
            }
        }

        internal fun isPatchAllowedByEntitlement(
            layerCount: Int,
            hasSplitBounds: Boolean,
            hasCustomInst: Boolean,
            entitlementJson: String?
        ): Boolean {
            val features = extractEntitlementFeatures(entitlementJson)
            if (layerCount > 1 && "Combi4Timbre" !in features) return false
            if (hasSplitBounds && "SplitZones" !in features) return false
            if (hasCustomInst && "CustomBankImport" !in features) return false
            return true
        }
    }

    private var webView: WebView? = null
    private var midiManager: MidiInputManager? = null
    private var audioDeviceCallback: android.media.AudioDeviceCallback? = null
    private val audioRouteHandler = Handler(Looper.getMainLooper())
    private val audioCallbackArmed = AtomicBoolean(false)
    private var pendingAudioRestart: Runnable? = null
    private val manualAudioDeviceId = java.util.concurrent.atomic.AtomicInteger(0)
    private lateinit var banksDir: File
    private lateinit var userBanksDir: File
    private val allowedImportPaths = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val ioExec = Executors.newSingleThreadExecutor()
    private val sfxExec = Executors.newSingleThreadExecutor()
    private val soundbankExec = Executors.newSingleThreadExecutor()
    private val syncExec = Executors.newSingleThreadExecutor()
    private val aiExec = Executors.newCachedThreadPool()
    private val localSyncServer = LocalSyncServer()
    private val midiDeviceName = AtomicReference("No MIDI Device")
    private val midiActivityPulse = AtomicBoolean(false)
    private val trustedOriginActive = AtomicBoolean(false)
    private val bridgeActive = AtomicBoolean(true)
    private val mediaPlayingActive = AtomicBoolean(false)
    private val jsBridge = StudioJsBridge()

    // Latest-wins patch coalescing: rapid taps through presets skip stale intermediate loads
    private val pendingPatchJson = AtomicReference<String?>(null)
    private val lastPatchLoadError = AtomicReference<String?>(null)
    private val lastFxSeq = java.util.concurrent.atomic.AtomicLong(0L)
    private val lastPatchSeq = java.util.concurrent.atomic.AtomicLong(0L)
    private val activeRecordingPath = AtomicReference<String?>(null)
    private val patchWorkerScheduled = AtomicBoolean(false)
    private val soundbankDownloading = AtomicBoolean(false)
    private val soundbankProgressPct = java.util.concurrent.atomic.AtomicInteger(0)
    private val soundbankActivePackId = AtomicReference<String>("")
    private val soundbankLastError = AtomicReference<String>("")
    private val soundbankLastProgressMs = java.util.concurrent.atomic.AtomicLong(0L)
    private val activeSoundbankConn = AtomicReference<java.net.HttpURLConnection?>(null)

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

    // Native Android SAF picker for importing user .sf2 / .wav instruments
    private val userSoundPickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != RESULT_OK || result.data?.data == null) {
            emitUserSoundPicked(JSONObject().put("ok", false).put("cancelled", true))
            return@registerForActivityResult
        }
        val uri = result.data!!.data!!
        if (!ioExec.isShutdown) {
            ioExec.execute {
                handlePickedUserSoundUri(uri)
            }
        }
    }

    private fun queryDisplayName(uri: Uri): String {
        return runCatching {
            contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                }
        }.getOrNull()?.takeIf { it.isNotBlank() }
            ?: uri.lastPathSegment?.substringAfterLast('/')
            ?: "user_sound"
    }

    private fun handlePickedUserSoundUri(uri: Uri) {
        val rawName = queryDisplayName(uri)
        val ext = rawName.substringAfterLast('.', "").lowercase()
        if (ext != "sf2" && ext != "wav") {
            emitUserSoundPicked(
                JSONObject()
                    .put("ok", false)
                    .put("error", "Please select a .sf2 SoundFont or .wav audio file.")
            )
            return
        }
        val maxBytes = 128L * 1024L * 1024L
        val outFile = File(cacheDir, "sg_import_${System.currentTimeMillis()}.$ext")
        val copied = runCatching {
            contentResolver.openInputStream(uri)?.use { input ->
                outFile.outputStream().use { output ->
                    val buf = ByteArray(32 * 1024)
                    var total = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > maxBytes) {
                            throw IllegalStateException("File exceeds 128 MB import limit")
                        }
                        output.write(buf, 0, n)
                    }
                    total
                }
            } ?: throw IllegalStateException("Could not open selected file")
        }
        if (copied.isFailure) {
            runCatching { outFile.delete() }
            emitUserSoundPicked(
                JSONObject()
                    .put("ok", false)
                    .put("error", copied.exceptionOrNull()?.message ?: "Failed to read file")
            )
            return
        }
        val absPath = outFile.canonicalPath
        allowedImportPaths.add(absPath)
        val baseName = rawName.substringBeforeLast('.').take(64).ifBlank { "User Sound" }
        val payload = JSONObject()
            .put("ok", true)
            .put("kind", ext)
            .put("path", absPath)
            .put("name", baseName)
        if (ext == "wav") {
            wavUnityNote(outFile)?.let { payload.put("rootNote", it) }
        }
        if (ext == "sf2") {
            val presetsJson = NativeAudio.listSf2PresetsJson(absPath)
            val arr = runCatching { org.json.JSONArray(presetsJson) }.getOrNull()
                ?: org.json.JSONArray()
            if (arr.length() == 0) {
                allowedImportPaths.remove(absPath)
                runCatching { outFile.delete() }
                emitUserSoundPicked(
                    JSONObject()
                        .put("ok", false)
                        .put("error", "No valid presets found in this SF2 file.")
                )
                return
            }
            payload.put("presets", arr)
        }
        emitUserSoundPicked(payload)
    }

    private fun emitUserSoundPicked(payload: JSONObject) {
        val json = payload.toString()
        runOnUiThread {
            webView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('sg-user-sound-picked',{detail:$json}));",
                null
            )
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Full-screen immersive stage mode + keep screen awake
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.decorView.setBackgroundColor(Color.parseColor("#14151c"))
        WindowCompat.setDecorFitsSystemWindows(window, false)
        hideSystemBars()

        // Configure preferred external USB-C DAC / wired route & saved burst mode before start()
        val am = getSystemService(android.content.Context.AUDIO_SERVICE) as? android.media.AudioManager
        val initialBurstMode = getSavedBurstMode()
        val initialExtDev = resolveBestExternalDevice(am)
        NativeAudio.setRouteConfig(
            initialExtDev?.id ?: 0,
            pickPreferredSampleRate(initialExtDev?.sampleRates),
            initialBurstMode
        )

        // Boot native Rust + Oboe AAudio Low-Latency engine first, with visible fallback + bounded retry
        if (!NativeAudio.start()) {
            Log.e("SoundGig", "Initial NativeAudio.start() failed — scheduling bounded retries")
            Toast.makeText(this, "SoundGig Audio starting… retrying audio device", Toast.LENGTH_SHORT).show()
            val retryHandler = Handler(Looper.getMainLooper())
            val retryDelaysMs = longArrayOf(300L, 900L, 2000L)
            fun attemptStart(idx: Int) {
                retryHandler.postDelayed({
                    if (isFinishing || isDestroyed || !lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) return@postDelayed
                    if (NativeAudio.start()) {
                        Log.i("SoundGig", "NativeAudio.start() succeeded on retry ${idx + 1}")
                    } else if (idx + 1 < retryDelaysMs.size) {
                        attemptStart(idx + 1)
                    } else {
                        Log.e("SoundGig", "NativeAudio.start() failed after ${retryDelaysMs.size} retries")
                        Toast.makeText(
                            this,
                            "Audio engine could not open output stream — check audio device",
                            Toast.LENGTH_LONG
                        ).show()
                    }
                }, retryDelaysMs[idx])
            }
            attemptStart(0)
        }
        banksDir = NativeAudio.initBanksLazy(this)
        userBanksDir = File(filesDir, "user_banks").apply { if (!exists()) mkdirs() }
        NativeAudio.registerUserBanksDir(userBanksDir.absolutePath)

        // Reopen Oboe cleanly on USB-OTG / external output hot-plug so Android negotiates
        // a direct LowLatency/Exclusive stream for the newly attached DAC while preserving engine state.
        if (am != null) {
            val cb = object : android.media.AudioDeviceCallback() {
                override fun onAudioDevicesAdded(addedDevices: Array<out android.media.AudioDeviceInfo>?) {
                    if (!audioCallbackArmed.get() || addedDevices.isNullOrEmpty()) return
                    if (addedDevices.any(::isExternalAudioOutput)) {
                        scheduleAudioStreamReopen("added")
                    }
                }

                override fun onAudioDevicesRemoved(removedDevices: Array<out android.media.AudioDeviceInfo>?) {
                    if (!audioCallbackArmed.get() || removedDevices.isNullOrEmpty()) return
                    if (removedDevices.any(::isExternalAudioOutput)) {
                        scheduleAudioStreamReopen("removed")
                    }
                }
            }
            audioDeviceCallback = cb
            am.registerAudioDeviceCallback(cb, audioRouteHandler)
            audioRouteHandler.postDelayed({ audioCallbackArmed.set(true) }, 600L)
        }

        // Opt-in perf/battery harness: enabled only when launched with --ez perf_harness true.
        PerfSampler.startIfRequested(applicationContext, intent)

        midiManager = MidiInputManager(
            context = this,
            onActivity = { midiActivityPulse.set(true) },
            onDeviceChanged = { name -> midiDeviceName.set(name) }
        ).also { it.start() }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(TRUSTED_ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val wv = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#14151c"))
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
                // Studio UI is served locally from the APK via WebViewAssetLoader; disable
                // HTTP disk caching so reinstalling a same-versionCode APK always loads fresh UI.
                cacheMode = WebSettings.LOAD_NO_CACHE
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
                override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                    super.onPageStarted(view, url, favicon)
                    trustedOriginActive.set(isTrustedStudioOrigin(url))
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    trustedOriginActive.set(isTrustedStudioOrigin(url))
                }

                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val url = request?.url?.toString() ?: return true
                    // Only allow navigation inside bundled Studio local assets
                    return !isTrustedStudioOrigin(url)
                }

                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val url = request.url.toString()
                    if (isAllowedGeminiApiUrl(url) || isAllowedLyricsUrl(url) || isAllowedSoundbankUrl(url)) {
                        return null
                    }
                    if (!isTrustedAssetUrl(url)) {
                        return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), null)
                    }
                    return assetLoader.shouldInterceptRequest(request.url)
                }

                @Deprecated("Deprecated in Java")
                override fun shouldInterceptRequest(view: WebView, url: String): WebResourceResponse? {
                    if (isAllowedGeminiApiUrl(url) || isAllowedLyricsUrl(url) || isAllowedSoundbankUrl(url)) {
                        return null
                    }
                    if (!isTrustedAssetUrl(url)) {
                        return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), null)
                    }
                    return assetLoader.shouldInterceptRequest(Uri.parse(url))
                }
            }
            addJavascriptInterface(jsBridge, "__SOUNDGIG_ANDROID__")
        }

        webView = wv
        setContentView(wv)
        trustedOriginActive.set(true)
        wv.loadUrl("${TRUSTED_STUDIO_PREFIX}index.html")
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

    override fun onPause() {
        super.onPause()
        PerfSampler.setForeground(false)
        // Keep audio alive while picking files, playing background Media Player, or recording WAV.
        if (shouldPauseAudioOnBackground(
                pendingFileCallback != null,
                mediaPlayingActive.get(),
                activeRecordingPath.get() != null
            )
        ) {
            NativeAudio.panic()
            NativeAudio.pause()
        }
    }

    override fun onResume() {
        super.onResume()
        PerfSampler.setForeground(true)
        NativeAudio.resume()
    }

    override fun onStop() {
        super.onStop()
        // Keep audio alive during file picker, active Media Player, or active WAV recording.
        if (shouldPauseAudioOnBackground(
                pendingFileCallback != null,
                mediaPlayingActive.get(),
                activeRecordingPath.get() != null
            )
        ) {
            // Release cold sample banks when backgrounded so MIUI / Android LMK never kills the launcher
            NativeAudio.panic()
            NativeAudio.pause()
            ioExec.execute { NativeAudio.trimCache(96) }
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            ioExec.execute { NativeAudio.trimCache(128) }
        }
    }

    private fun getSavedBurstMode(): Int = runCatching {
        val prefs = getSharedPreferences(AUDIO_PREFS_NAME, MODE_PRIVATE)
        sanitizeBurstMode(prefs.getInt(PREF_OBOE_BURST_MODE, 0))
    }.getOrDefault(0)

    private fun saveBurstMode(mode: Int) {
        val safe = sanitizeBurstMode(mode)
        runCatching {
            getSharedPreferences(AUDIO_PREFS_NAME, MODE_PRIVATE)
                .edit()
                .putInt(PREF_OBOE_BURST_MODE, safe)
                .apply()
        }
    }

    private fun resolveBestExternalDevice(am: android.media.AudioManager?): android.media.AudioDeviceInfo? {
        if (am == null) return null
        return runCatching {
            am.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)
                .filter { it.isSink && externalRoutePriority(it.type) > 0 }
                .maxWithOrNull(compareBy<android.media.AudioDeviceInfo>({ externalRoutePriority(it.type) }, { it.id }))
        }.getOrNull()
    }

    private fun resolveRouteTarget(am: android.media.AudioManager?): Pair<Int, Int> {
        val manualId = manualAudioDeviceId.get()
        if (manualId > 0 && am != null) {
            val found = runCatching {
                am.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)
                    .firstOrNull { it.isSink && it.id == manualId }
            }.getOrNull()
            if (found != null) {
                return Pair(found.id, pickPreferredSampleRate(found.sampleRates))
            }
            manualAudioDeviceId.set(0)
        }
        val best = resolveBestExternalDevice(am)
        return Pair(best?.id ?: 0, pickPreferredSampleRate(best?.sampleRates))
    }

    private fun isExternalAudioOutput(info: android.media.AudioDeviceInfo): Boolean =
        info.isSink && externalRoutePriority(info.type) > 0

    private fun scheduleAudioStreamReopen(reason: String) {
        pendingAudioRestart?.let { audioRouteHandler.removeCallbacks(it) }
        val r = Runnable {
            pendingAudioRestart = null
            if (isFinishing || isDestroyed || !bridgeActive.get() || ioExec.isShutdown) return@Runnable
            if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) return@Runnable
            ioExec.execute {
                val am = getSystemService(android.content.Context.AUDIO_SERVICE) as? android.media.AudioManager
                val (targetId, targetRate) = resolveRouteTarget(am)
                val burstMode = getSavedBurstMode()
                NativeAudio.setRouteConfig(targetId, targetRate, burstMode)
                val ok = NativeAudio.restartStream()
                Log.i("SoundGig", "Audio route reopen ($reason): dev=$targetId sr=$targetRate burstMode=$burstMode ok=$ok")
            }
        }
        pendingAudioRestart = r
        audioRouteHandler.postDelayed(r, 350L)
    }

    override fun onDestroy() {
        super.onDestroy()
        localSyncServer.stop()
        syncExec.shutdownNow()
        aiExec.shutdownNow()
        bridgeActive.set(false)
        trustedOriginActive.set(false)
        audioCallbackArmed.set(false)
        pendingAudioRestart?.let { audioRouteHandler.removeCallbacks(it) }
        pendingAudioRestart = null
        audioDeviceCallback?.let { cb ->
            val am = getSystemService(android.content.Context.AUDIO_SERVICE) as? android.media.AudioManager
            runCatching { am?.unregisterAudioDeviceCallback(cb) }
        }
        audioDeviceCallback = null
        pendingPatchJson.set(null)
        val finishedRecPath = activeRecordingPath.getAndSet(null)
        if (finishedRecPath != null) {
            runCatching { NativeAudio.recorderStop() }
            runCatching { saveRecordingToMediaStore(finishedRecPath) }
        }
        midiManager?.stop()
        PerfSampler.stop()
        mediaPlayingActive.set(false)
        MediaPlaybackService.stop(applicationContext)
        webView?.destroy()
        webView = null
        ioExec.shutdownNow()
        sfxExec.shutdownNow()
        runCatching { activeSoundbankConn.getAndSet(null)?.disconnect() }
        soundbankExec.shutdownNow()
        // Safe stop: NativeAudio.stop() acquires exclusive mEngineLock before freeing Rust SgEngine
        NativeAudio.stop()
    }

    private fun saveRecordingToMediaStore(rawPath: String): String? {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.Q) return null
        if (rawPath.isBlank() || rawPath.contains('\u0000')) return null
        return runCatching {
            val file = File(rawPath).canonicalFile
            if (!file.exists() || !file.isFile || !file.name.endsWith(".wav", ignoreCase = true)) {
                return null
            }
            val resolver = applicationContext.contentResolver
            val values = android.content.ContentValues().apply {
                put(android.provider.MediaStore.Audio.Media.DISPLAY_NAME, file.name)
                put(android.provider.MediaStore.Audio.Media.MIME_TYPE, "audio/wav")
                put(
                    android.provider.MediaStore.Audio.Media.RELATIVE_PATH,
                    "${android.os.Environment.DIRECTORY_MUSIC}/SoundGig Studio"
                )
                put(android.provider.MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(
                android.provider.MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                values
            ) ?: return null
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    file.inputStream().use { input ->
                        input.copyTo(out)
                    }
                } ?: throw IllegalStateException("openOutputStream returned null")
                values.clear()
                values.put(android.provider.MediaStore.Audio.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                "Music/SoundGig Studio/${file.name}"
            } catch (e: Exception) {
                runCatching { resolver.delete(uri, null, null) }
                Log.w("SoundGig", "MediaStore save failed: ${e.message}")
                null
            }
        }.getOrNull()
    }

    private fun shareRecordingFile(rawPath: String): Boolean {
        if (rawPath.isBlank() || rawPath.contains('\u0000')) return false
        return runCatching {
            val file = File(rawPath).canonicalFile
            if (!file.exists() || !file.isFile || !file.name.endsWith(".wav", ignoreCase = true)) {
                return false
            }
            val musicRoot = (getExternalFilesDir(android.os.Environment.DIRECTORY_MUSIC) ?: filesDir).canonicalPath
            val internalRoot = filesDir.canonicalPath
            val path = file.canonicalPath
            val allowed = path.startsWith(musicRoot + File.separator) || path.startsWith(internalRoot + File.separator)
            if (!allowed) return false

            val uri = androidx.core.content.FileProvider.getUriForFile(
                this,
                "${applicationContext.packageName}.fileprovider",
                file
            )
            val intent = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                type = "audio/wav"
                putExtra(android.content.Intent.EXTRA_STREAM, uri)
                addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            runOnUiThread {
                runCatching {
                    startActivity(android.content.Intent.createChooser(intent, "Share SoundGig Recording"))
                }
            }
            true
        }.getOrDefault(false)
    }

    internal fun webViewForTest(): WebView? = webView

    internal fun setTrustedOriginForTest(trusted: Boolean) {
        trustedOriginActive.set(trusted)
    }

    internal fun invokeBridgeForTest(cmd: String, argsJson: String?): String =
        jsBridge.invoke(cmd, argsJson)

    internal fun callDirectBridgeNoteOnForTest(note: Int, velocity: Int) {
        jsBridge.noteOn(note, velocity)
    }

    internal fun callDirectBridgePitchBendForTest(semitones: Float) {
        jsBridge.pitchBend(semitones)
    }

    private fun scheduleLatestPatchLoad(payload: String) {
        if (!bridgeActive.get() || ioExec.isShutdown) return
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
                            var loaded = NativeAudio.syncStudioPatch(next, banksDir.absolutePath)
                            // Self-heal: if any bank was corrupt/missing on disk, force re-extract and retry once
                            if (!loaded && pendingPatchJson.get() == null && neededList.isNotEmpty()) {
                                for (bankId in neededList) {
                                    if (pendingPatchJson.get() != null) break
                                    NativeAudio.ensureBankExtracted(applicationContext, banksDir, bankId, force = true)
                                }
                                if (pendingPatchJson.get() == null) {
                                    loaded = NativeAudio.syncStudioPatch(next, banksDir.absolutePath)
                                }
                            }
                            if (loaded) {
                                lastPatchLoadError.set(null)
                            } else if (pendingPatchJson.get() == null) {
                                Log.w("SoundGig", "sg_sync_patch async load failed after retry")
                                lastPatchLoadError.set("async_patch_load_failed")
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
        private fun isDirectCallAllowed(): Boolean =
            bridgeActive.get() && trustedOriginActive.get()

        // Zero-JSON direct primitive JNI fast paths (eliminates JSON.stringify/JSONObject on keyboard swipes)
        @JavascriptInterface
        fun noteOn(note: Int, velocity: Int) {
            if (!isDirectCallAllowed()) return
            NativeAudio.noteOn(clampNote(note), clampVelocity(velocity))
        }

        @JavascriptInterface
        fun noteOff(note: Int) {
            if (!isDirectCallAllowed()) return
            NativeAudio.noteOff(clampNote(note))
        }

        @JavascriptInterface
        fun sustain(down: Boolean) {
            if (!isDirectCallAllowed()) return
            NativeAudio.sustain(down)
        }

        @JavascriptInterface
        fun pitchBend(semitones: Float) {
            if (!isDirectCallAllowed()) return
            NativeAudio.pitchBend(clampFinite(semitones, -24f, 24f, 0f))
        }

        @JavascriptInterface
        fun modWheel(amount: Float) {
            if (!isDirectCallAllowed()) return
            NativeAudio.modWheel(clampFinite(amount, 0f, 1f, 0f))
        }

        @JavascriptInterface
        fun filterCutoff(scale: Float) {
            if (!isDirectCallAllowed()) return
            NativeAudio.filterCutoffScale(clampFinite(scale, 0.05f, 4f, 1f), 0f)
        }

        @JavascriptInterface
        fun filterCutoffQ(scale: Float, resonance: Float) {
            if (!isDirectCallAllowed()) return
            NativeAudio.filterCutoffScale(
                clampFinite(scale, 0.05f, 4f, 1f),
                clampFinite(resonance, 0f, 8f, 0f)
            )
        }

        @JavascriptInterface
        fun invoke(cmd: String, argsJson: String?): String {
            if (!validateBridgeRequest(trustedOriginActive.get(), bridgeActive.get(), cmd, argsJson)) {
                if (cmd == "import_license_code") {
                    return JSONObject()
                        .put("success", false)
                        .put(
                            "error",
                            "SG-LIC-DIAG-4: bridge rejected request (trusted=${trustedOriginActive.get()}, active=${bridgeActive.get()}, allowed=${isAllowedCommand(cmd)}, argsLen=${argsJson?.length ?: 0})."
                        )
                        .toString()
                }
                return "null"
            }
            val args = runCatching {
                if (argsJson.isNullOrBlank()) JSONObject() else JSONObject(argsJson)
            }.getOrElse { JSONObject() }

            return when (cmd) {
                // Ultra-low-latency direct JNI hot path (zero thread hop, <0.1ms)
                "sg_note_on" -> {
                    NativeAudio.noteOn(clampNote(args.optInt("note", 60)), clampVelocity(args.optInt("velocity", 95)))
                    "null"
                }
                "sg_note_off" -> {
                    NativeAudio.noteOff(clampNote(args.optInt("note", 60)))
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
                    NativeAudio.pitchBend(clampFinite(args.optDouble("semitones", 0.0).toFloat(), -24f, 24f, 0f))
                    "null"
                }
                "sg_mod_wheel" -> {
                    NativeAudio.modWheel(clampFinite(args.optDouble("amount", 0.0).toFloat(), 0f, 1f, 0f))
                    "null"
                }
                "sg_expression" -> {
                    NativeAudio.expression(clampFinite(args.optDouble("amount", 1.0).toFloat(), 0f, 1f, 1f))
                    "null"
                }
                "sg_filter_cutoff" -> {
                    val scale = clampFinite(args.optDouble("scale", 1.0).toFloat(), 0.05f, 4f, 1f)
                    val resonance = if (args.has("resonance")) {
                        clampFinite(args.optDouble("resonance", 0.0).toFloat(), 0f, 8f, 0f)
                    } else {
                        0f
                    }
                    NativeAudio.filterCutoffScale(scale, resonance)
                    "null"
                }
                "sg_panic" -> {
                    NativeAudio.panic()
                    "null"
                }
                "sg_set_master_volume" -> {
                    NativeAudio.setMasterVolume(clampFinite(args.optDouble("gain", 2.85056).toFloat(), 0f, NativeAudio.MAX_MASTER_GAIN, 2.85056f))
                    "null"
                }
                "sg_set_drone" -> {
                    if (args.has("profile")) {
                        NativeAudio.setDroneProfile(args.optInt("profile", 0).coerceIn(0, 11))
                    }
                    NativeAudio.setDrone(
                        args.optBoolean("enabled", false),
                        clampNote(args.optInt("rootNote", 36)),
                        clampFinite(args.optDouble("volume", 0.45).toFloat(), 0f, 1.5f, 0.45f),
                        clampFinite(args.optDouble("brightnessHz", 950.0).toFloat(), 120f, 18000f, 950f)
                    )
                    "null"
                }
                "sg_set_speaker_relief" -> {
                    NativeAudio.setSpeakerRelief(args.optBoolean("enabled", false))
                    "null"
                }
                "sg_set_performance" -> {
                    val scaleIdx = parseScaleIndex(args.optString("scale", "chromatic"))
                    val rawRoot = args.optInt("scaleRoot", 0)
                    val scaleRoot = ((rawRoot % 12) + 12) % 12
                    val velCurveIdx = parseVelCurveIndex(args.optString("velCurve", "linear"))
                    NativeAudio.setPerformance(scaleIdx, scaleRoot, velCurveIdx)
                    "null"
                }
                "sg_set_arp" -> {
                    val enabled = args.optBoolean("enabled", false)
                    val latch = args.optBoolean("latch", false)
                    val patIdx = parseArpPatternIndex(args.optString("pattern", "up"))
                    val divIdx = parseArpDivisionIndex(args.optString("division", "1/8"))
                    val bpm = clampFinite(args.optDouble("bpm", 120.0).toFloat(), 30f, 300f, 120f)
                    val octaves = args.optInt("octaves", 1).coerceIn(1, 4)
                    val gate = clampFinite(args.optDouble("gate", 0.75).toFloat(), 0.1f, 1.0f, 0.75f)
                    val swing = clampFinite(args.optDouble("swing", 0.0).toFloat(), 0f, 0.75f, 0f)
                    NativeAudio.setArp(enabled, latch, patIdx, divIdx, bpm, octaves, gate, swing)
                    "null"
                }
                "sg_set_cue_routing" -> {
                    val splitMonoCue = args.optBoolean("splitMonoCue", false)
                    val clickEnabled = args.optBoolean("clickEnabled", false)
                    val clickBpm = clampFinite(args.optDouble("clickBpm", 120.0).toFloat(), 40f, 240f, 120f)
                    val clickGain = clampFinite(args.optDouble("clickGain", 0.5).toFloat(), 0f, 1f, 0.5f)
                    NativeAudio.setCueRouting(splitMonoCue, clickEnabled, clickBpm, clickGain)
                    "null"
                }
                "sg_recorder_toggle" -> {
                    val existing = activeRecordingPath.get()
                    if (existing != null) {
                        NativeAudio.recorderStop()
                        activeRecordingPath.set(null)
                        if (!ioExec.isShutdown) {
                            ioExec.execute {
                                val publicPath = saveRecordingToMediaStore(existing)
                                if (publicPath != null) {
                                    runOnUiThread {
                                        android.widget.Toast.makeText(
                                            applicationContext,
                                            "Saved to $publicPath",
                                            android.widget.Toast.LENGTH_LONG
                                        ).show()
                                    }
                                }
                            }
                        }
                        JSONObject.quote(existing)
                    } else {
                        val entJson = LicenseVault.entitlementJson(applicationContext)
                        val ent = runCatching { JSONObject(entJson) }.getOrNull()
                        val features = ent?.optJSONArray("features")
                        var hasRecorder = false
                        if (features != null) {
                            for (i in 0 until features.length()) {
                                if (features.optString(i) == "WavRecorder") {
                                    hasRecorder = true
                                    break
                                }
                            }
                        }
                        if (!hasRecorder) {
                            "null"
                        } else {
                            val dir = getExternalFilesDir(android.os.Environment.DIRECTORY_MUSIC) ?: filesDir
                            if (!dir.exists()) dir.mkdirs()
                            val stamp = java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US)
                                .format(java.util.Date())
                            val file = File(dir, "SoundGig_Session_${stamp}.wav")
                            if (NativeAudio.recorderStart(file.absolutePath)) {
                                activeRecordingPath.set(file.absolutePath)
                                JSONObject.quote(file.absolutePath)
                            } else {
                                Log.w("SoundGig", "sg_recorder_toggle failed to start recording")
                                "null"
                            }
                        }
                    }
                }
                "sg_share_recording" -> {
                    val rawPath = args.optString("path", "")
                    val shared = shareRecordingFile(rawPath)
                    if (shared) """{"ok":true}""" else """{"ok":false,"error":"invalid_recording_path"}"""
                }
                "sg_sync_fx" -> {
                    val seq = args.optLong("seq", 0L)
                    if (!isMonotonicSeqUpdate(seq, lastFxSeq)) {
                        Log.w("SoundGig", "sg_sync_fx dropped stale/duplicate seq=$seq <= ${lastFxSeq.get()}")
                        return """{"ok":false,"error":"stale_fx_seq"}"""
                    }
                    val fxObj = args.optJSONObject("fx")
                    val fxStr = fxObj?.toString()
                    val applied = if (isFxPayloadSizeAllowed(fxStr)) {
                        NativeAudio.setFxJson(fxStr!!)
                    } else {
                        false
                    }
                    if (!applied) {
                        Log.w("SoundGig", "sg_sync_fx rejected (payloadLen=${fxStr?.length ?: 0})")
                    }
                    formatSyncFxResult(fxStr, applied)
                }
                "sg_stop_bank_note" -> {
                    NativeAudio.stopBankNote(clampNote(args.optInt("note", 60)))
                    "null"
                }
                "sg_stop_one_shots" -> {
                    NativeAudio.stopOneShots()
                    "null"
                }
                "sg_show_window" -> "null"
                "sg_set_orientation_mode" -> {
                    val targetOrientation = parseOrientationMode(args.optString("mode", "landscape"))
                    runOnUiThread {
                        if (requestedOrientation != targetOrientation) {
                            requestedOrientation = targetOrientation
                        }
                    }
                    """{"ok":true}"""
                }
                "sg_soundbank_status" -> {
                    val banksDir = File(filesDir, "banks_v3")
                    val installed = banksDir.listFiles { f -> f.isFile && f.name.endsWith(".sgig") }?.size ?: 0
                    val freeMb = (filesDir.usableSpace / (1024L * 1024L)).toInt()
                    val packsObj = JSONObject()
                    val receiptFiles = banksDir.listFiles { f ->
                        f.isFile && f.name.startsWith(".pack-") && f.name.endsWith(".json")
                    } ?: emptyArray()
                    for (rf in receiptFiles) {
                        try {
                            val rj = JSONObject(rf.readText())
                            val pid = rj.optString("packId", "").trim()
                            if (pid.isEmpty()) continue
                            val filesMap = rj.optJSONObject("files") ?: JSONObject()
                            var total = 0
                            var missing = 0
                            val keys = filesMap.keys()
                            while (keys.hasNext()) {
                                val fname = keys.next()
                                val expectedLen = filesMap.optLong(fname, -1L)
                                total++
                                val f = File(banksDir, fname)
                                if (!f.isFile || f.length() <= 0L || (expectedLen > 0L && f.length() != expectedLen)) {
                                    missing++
                                }
                            }
                            packsObj.put(
                                pid,
                                JSONObject().apply {
                                    put("sha256", rj.optString("sha256", ""))
                                    put("intact", total > 0 && missing == 0)
                                    put("fileCount", total)
                                    put("missingCount", missing)
                                }
                            )
                        } catch (_: Throwable) {
                            // Ignore malformed receipt; UI will treat pack as needing download/repair
                        }
                    }
                    JSONObject().apply {
                        put("installedCount", installed)
                        put("freeSpaceMb", freeMb)
                        put("downloading", soundbankDownloading.get())
                        put("progressPct", soundbankProgressPct.get())
                        put("activePackId", soundbankActivePackId.get() ?: "")
                        put("lastError", soundbankLastError.get() ?: "")
                        put("packs", packsObj)
                    }.toString()
                }
                "sg_download_soundbank_pack" -> {
                    val packId = args.optString("packId", "").trim()
                    val url = args.optString("url", "").trim()
                    val expectedSha = args.optString("sha256", "").trim().lowercase()
                    val repair = args.optBoolean("repair", false)
                    val lastProg = soundbankLastProgressMs.get()
                    if (soundbankDownloading.get() && lastProg > 0L && (System.currentTimeMillis() - lastProg) > 45_000L) {
                        Log.w("SoundGig", "Resetting stalled soundbank download (pack=${soundbankActivePackId.get()})")
                        runCatching { activeSoundbankConn.getAndSet(null)?.disconnect() }
                        soundbankActivePackId.set("")
                        soundbankLastProgressMs.set(0L)
                        soundbankDownloading.set(false)
                    }
                    if (!isAllowedSoundbankUrl(url)) {
                        """{"ok":false,"error":"untrusted_soundbank_url"}"""
                    } else if (!soundbankDownloading.compareAndSet(false, true)) {
                        """{"ok":false,"error":"download_already_in_progress"}"""
                    } else {
                        soundbankActivePackId.set(packId)
                        soundbankProgressPct.set(0)
                        soundbankLastError.set("")
                        soundbankLastProgressMs.set(System.currentTimeMillis())
                        try {
                            soundbankExec.execute {
                                downloadAndExtractSoundbankPack(packId, url, expectedSha, repair)
                            }
                            """{"ok":true,"started":true}"""
                        } catch (t: Throwable) {
                            Log.e("SoundGig", "Failed to start soundbank download", t)
                            soundbankActivePackId.set("")
                            soundbankLastProgressMs.set(0L)
                            soundbankLastError.set(t.message ?: t.javaClass.simpleName)
                            soundbankDownloading.set(false)
                            """{"ok":false,"error":"download_start_failed"}"""
                        }
                    }
                }

                // Coalesced lazy on-demand patch switching (never stalls WebView UI thread)
                "sg_sync_patch" -> {
                    val payloadObj = args.optJSONObject("payload")
                    val payload = payloadObj?.toString()
                    if (payloadObj == null || !isPatchPayloadSizeAllowed(payload)) {
                        Log.w("SoundGig", "sg_sync_patch rejected invalid/oversized payload (len=${payload?.length ?: 0})")
                        return formatSyncPatchResult(false, "invalid_or_oversized_patch_payload")
                    }
                    val layers = payloadObj.optJSONArray("layers")
                    val layerCount = layers?.length() ?: 0
                    var hasSplitBounds = false
                    var hasCustomInst = false
                    if (layers != null) {
                        for (i in 0 until layers.length()) {
                            val layer = layers.optJSONObject(i) ?: continue
                            val keyLow = layer.optInt("key_low", layer.optInt("keyLow", 0))
                            val keyHigh = layer.optInt("key_high", layer.optInt("keyHigh", 127))
                            val velLow = layer.optInt("vel_low", layer.optInt("velLow", 1))
                            val velHigh = layer.optInt("vel_high", layer.optInt("velHigh", 127))
                            if (hasLayerSplitBounds(keyLow, keyHigh, velLow, velHigh)) {
                                hasSplitBounds = true
                            }
                            val inst = layer.optString("inst", "")
                            if (isCustomOrUserInstrument(inst)) {
                                hasCustomInst = true
                            }
                        }
                    }
                    val entJson = LicenseVault.entitlementJson(applicationContext)
                    if (!isPatchAllowedByEntitlement(layerCount, hasSplitBounds, hasCustomInst, entJson)) {
                        Log.w("SoundGig", "sg_sync_patch rejected by entitlement (layers=$layerCount, split=$hasSplitBounds, custom=$hasCustomInst)")
                        return formatSyncPatchResult(false, "entitlement_required")
                    }
                    val seq = args.optLong("seq", 0L)
                    if (!isMonotonicSeqUpdate(seq, lastPatchSeq)) {
                        Log.w("SoundGig", "sg_sync_patch dropped stale/duplicate seq=$seq <= ${lastPatchSeq.get()}")
                        return formatSyncPatchResult(false, "stale_patch_seq")
                    }
                    scheduleLatestPatchLoad(payload!!)
                    formatSyncPatchResult(true)
                }
                "sg_play_bank_note" -> {
                    val inst = sanitizeInstName(args.optString("inst", ""))
                    val note = clampNote(args.optInt("note", 60))
                    val vel = clampVelocity(args.optInt("velocity", 110))
                    val gain = clampFinite(args.optDouble("gain", 1.0).toFloat(), 0.05f, 2.5f, 1.0f)
                    if (isCustomOrUserInstrument(inst) &&
                        !isFeatureAllowedByEntitlement(
                            "CustomBankImport",
                            LicenseVault.entitlementJson(applicationContext)
                        )
                    ) {
                        return "null"
                    }
                    if (inst.isNotEmpty() && bridgeActive.get() && !sfxExec.isShutdown) {
                        sfxExec.execute {
                            if (!bridgeActive.get()) return@execute
                            val bankId = NativeAudio.resolveBankForInst(inst)
                            if (isCustomOrUserInstrument(bankId) &&
                                !isFeatureAllowedByEntitlement(
                                    "CustomBankImport",
                                    LicenseVault.entitlementJson(applicationContext)
                                )
                            ) {
                                return@execute
                            }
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
                    val fb = midiManager?.feedback
                    val ccArr = org.json.JSONArray()
                    if (fb != null) {
                        for ((cc, v) in fb.drainCcs()) {
                            ccArr.put(org.json.JSONArray().put(cc).put(v))
                        }
                    }
                    base.put("sustainEvent", fb?.takeSustainEvent() ?: -1)
                    base.put("programChange", fb?.takeProgramChange() ?: -1)
                    base.put("ccEvents", ccArr)
                    val isPatchLoading = patchWorkerScheduled.get() || pendingPatchJson.get() != null
                    base.put("loading", isPatchLoading)
                    base.put("patchLoading", isPatchLoading)
                    base.put("patchLoadError", lastPatchLoadError.getAndSet(null) ?: JSONObject.NULL)
                    base.put("recording", activeRecordingPath.get() != null)
                    val streamDevId = NativeAudio.getStreamDeviceId()
                    val am = getSystemService(android.content.Context.AUDIO_SERVICE) as? android.media.AudioManager
                    val outputTypes = runCatching {
                        am?.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)
                            ?.filter { it.isSink }
                            ?.associate { it.id to it.type }
                            ?: emptyMap()
                    }.getOrDefault(emptyMap())
                    val activeRouteName = resolveActiveAudioRouteName(streamDevId, outputTypes)
                    if (activeRouteName != null) {
                        base.put("audioRoute", activeRouteName)
                    }
                    base.toString()
                }
                "sg_list_devices" -> {
                    val am = getSystemService(android.content.Context.AUDIO_SERVICE) as? android.media.AudioManager
                    val sinks = runCatching {
                        am?.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)
                            ?.filter { it.isSink && isSelectableAudioSinkType(it.type) }
                            ?.sortedWith(
                                compareByDescending<android.media.AudioDeviceInfo> { externalRoutePriority(it.type) }
                                    .thenByDescending { it.id }
                            )
                            ?: emptyList()
                    }.getOrDefault(emptyList())

                    val audioArr = org.json.JSONArray()
                    audioArr.put(AUTO_AUDIO_ROUTE_LABEL)
                    val manualId = manualAudioDeviceId.get()
                    var currentAudioName = AUTO_AUDIO_ROUTE_LABEL
                    for (sink in sinks) {
                        val label = formatAudioRouteLabel(sink.type, sink.productName?.toString(), sink.id)
                        audioArr.put(label)
                        if (manualId > 0 && sink.id == manualId) {
                            currentAudioName = label
                        }
                    }

                    val midiName = midiDeviceName.get()
                    val obj = JSONObject()
                    obj.put("audioDevices", audioArr)
                    obj.put("currentAudioDevice", currentAudioName)
                    obj.put("bufferFrames", NativeAudio.getBufferFrames())
                    obj.put("burstMode", NativeAudio.getBurstMode())
                    obj.put("isAndroid", true)
                    val midiArr = org.json.JSONArray()
                    if (midiName != "No MIDI Device" && midiName != "No MIDI") {
                        midiArr.put(midiName)
                    }
                    obj.put("midiPorts", midiArr)
                    obj.put("currentMidiPort", midiName)
                    obj.toString()
                }
                "sg_set_audio_device" -> {
                    val am = getSystemService(android.content.Context.AUDIO_SERVICE) as? android.media.AudioManager
                    val requestedDev = args.optString("device", "")
                    val rawBuf = if (args.has("bufferFrames")) args.optInt("bufferFrames", -1) else -1
                    val burstMode = if (rawBuf in 0..3) {
                        saveBurstMode(rawBuf)
                        rawBuf
                    } else {
                        getSavedBurstMode()
                    }
                    val parsedId = parseRouteDeviceId(requestedDev)
                    val (targetId, targetRate) = if (
                        requestedDev.isBlank() ||
                        requestedDev == AUTO_AUDIO_ROUTE_LABEL ||
                        parsedId <= 0
                    ) {
                        manualAudioDeviceId.set(0)
                        val best = resolveBestExternalDevice(am)
                        Pair(best?.id ?: 0, pickPreferredSampleRate(best?.sampleRates))
                    } else {
                        manualAudioDeviceId.set(parsedId)
                        val found = runCatching {
                            am?.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS)
                                ?.firstOrNull { it.isSink && it.id == parsedId }
                        }.getOrNull()
                        if (found != null) {
                            Pair(found.id, pickPreferredSampleRate(found.sampleRates))
                        } else {
                            manualAudioDeviceId.set(0)
                            val best = resolveBestExternalDevice(am)
                            Pair(best?.id ?: 0, pickPreferredSampleRate(best?.sampleRates))
                        }
                    }
                    val ok = NativeAudio.configureAudioRoute(targetId, targetRate, burstMode)
                    Log.i("SoundGig", "Audio route configured: dev=$targetId sr=$targetRate burstMode=$burstMode ok=$ok")
                    invoke("sg_list_devices", null)
                }
                "sg_set_midi_device" -> {
                    midiManager?.stop()
                    midiManager?.start()
                    JSONObject.quote(midiDeviceName.get())
                }
                "sg_trim_cache" -> {
                    val targetMb = args.optInt("targetMb", 64).coerceIn(32, 512)
                    if (!ioExec.isShutdown) {
                        ioExec.execute { NativeAudio.trimCache(targetMb) }
                    }
                    """{"ok":true,"targetMb":$targetMb}"""
                }
                "sg_media_playback_state" -> {
                    val playing = args.optBoolean("playing", false)
                    val title = args.optString("title", "").take(120)
                    mediaPlayingActive.set(playing)
                    if (playing) {
                        MediaPlaybackService.start(applicationContext, title)
                    } else {
                        MediaPlaybackService.stop(applicationContext)
                    }
                    """{"ok":true,"playing":$playing}"""
                }
                "sg_list_user_banks" -> {
                    NativeAudio.registerUserBanksDir(userBanksDir.absolutePath)
                    val json = NativeAudio.listUserBanksJson()
                    if (json.isBlank()) "[]" else json
                }
                "sg_pick_user_sound" -> {
                    if (!isFeatureAllowedByEntitlement(
                            "CustomBankImport",
                            LicenseVault.entitlementJson(applicationContext)
                        )
                    ) {
                        return """{"ok":false,"error":"Custom bank import requires a Pro license"}"""
                    }
                    runOnUiThread {
                        val pickIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                        }
                        runCatching {
                            userSoundPickerLauncher.launch(pickIntent)
                        }.onFailure {
                            emitUserSoundPicked(
                                JSONObject()
                                    .put("ok", false)
                                    .put("error", "No file picker available on this device.")
                            )
                        }
                    }
                    """{"ok":true}"""
                }
                "sg_import_user_sound" -> {
                    if (!isFeatureAllowedByEntitlement(
                            "CustomBankImport",
                            LicenseVault.entitlementJson(applicationContext)
                        )
                    ) {
                        return """{"ok":false,"error":"Custom bank import requires a Pro license"}"""
                    }
                    val rawPath = args.optString("path", "")
                    val kind = args.optString("kind", "").lowercase()
                    val bank = args.optInt("bank", 0).coerceIn(0, 65535)
                    val program = args.optInt("program", 0).coerceIn(0, 65535)
                    val rootNote = args.optInt("rootNote", 60).coerceIn(0, 127)
                    val name = args.optString("name", "").take(64)
                    val keepTmp = args.optBoolean("keepTemp", false)
                    val canonical = runCatching { File(rawPath).canonicalPath }.getOrDefault("")
                    val cachePrefix = runCatching { cacheDir.canonicalPath }.getOrDefault("")
                    if (canonical.isEmpty() || !canonical.startsWith(cachePrefix) || canonical !in allowedImportPaths) {
                        """{"ok":false,"error":"invalid_or_unpicked_file"}"""
                    } else {
                        NativeAudio.registerUserBanksDir(userBanksDir.absolutePath)
                        val result = NativeAudio.importUserSoundJson(canonical, kind, bank, program, rootNote, name)
                        if (!keepTmp) {
                            allowedImportPaths.remove(canonical)
                            runCatching { File(canonical).delete() }
                        }
                        if (result.isBlank()) """{"ok":false,"error":"import_failed"}""" else result
                    }
                }
                "sg_delete_user_bank" -> {
                    val id = args.optString("id", "").take(80)
                    val ok = NativeAudio.deleteUserBank(id)
                    """{"ok":$ok}"""
                }
                "sg_sync_server_start" -> localSyncServer.start().toString()
                "sg_sync_server_stop" -> {
                    localSyncServer.stop()
                    """{"ok":true,"running":false}"""
                }
                "sg_sync_server_status" -> localSyncServer.status().toString()
                "sg_sync_server_set_backup" -> {
                    val ok = localSyncServer.setLocalBackup(args.optString("backup", ""))
                    JSONObject().put("ok", ok).toString()
                }
                "sg_sync_server_take_pending" -> JSONObject()
                    .put("ok", true)
                    .put("backup", localSyncServer.takePendingBackup() ?: JSONObject.NULL)
                    .toString()
                "sg_sync_peer_pair" -> runSyncRequest {
                    val token = localSyncServer.pair(args.optString("url", ""), args.optString("pin", ""))
                    JSONObject().put("ok", token != null).put("token", token ?: JSONObject.NULL).toString()
                }
                "sg_sync_peer_fetch" -> runSyncRequest {
                    val backup = localSyncServer.fetch(args.optString("url", ""), args.optString("token", ""))
                    JSONObject().put("ok", backup != null).put("backup", backup ?: JSONObject.NULL).toString()
                }
                "sg_sync_peer_send" -> runSyncRequest {
                    val ok = localSyncServer.send(
                        args.optString("url", ""),
                        args.optString("token", ""),
                        args.optString("backup", "")
                    )
                    JSONObject().put("ok", ok).toString()
                }

                // Offline .sglic licensing: every decision is made by native Rust verification.
                "get_machine_code" -> JSONObject.quote(LicenseVault.machineCode(applicationContext))
                "get_entitlement" -> {
                    val result = LicenseVault.entitlementJson(applicationContext)
                    if (result.isEmpty()) "null" else result
                }
                "import_license_code" -> runCatching {
                    val licenseJson = LicenseVault.normalizeLicenseJson(args.optString("code", ""))
                    if (licenseJson.isEmpty()) {
                        JSONObject()
                            .put("success", false)
                            .put("error", "SG-LIC-DIAG-4: License code could not be read. Paste the full code from the generator.")
                            .toString()
                    } else if (licenseJson.length > MAX_PATCH_JSON_LEN) {
                        JSONObject()
                            .put("success", false)
                            .put("error", "SG-LIC-DIAG-4: License code is too large.")
                            .toString()
                    } else {
                        val probe = JSONObject(LicenseVault.readJson(applicationContext))
                        probe.put("licenseJson", licenseJson)
                        probe.put("tampered", false)
                        val machineCode = LicenseVault.machineCode(applicationContext)
                        val result = NativeAudio.licenseEntitlementJson(
                            probe.toString(),
                            machineCode,
                            System.currentTimeMillis() / 1000L
                        )
                        val snapshot = runCatching { JSONObject(result) }.getOrNull()
                        if (machineCode.isNotEmpty() && snapshot?.optBoolean("isLicensed") == true) {
                            LicenseVault.storeLicenseJson(applicationContext, licenseJson)
                            LicenseVault.entitlementJson(applicationContext)
                        } else {
                            val reason = snapshot?.optString("reason")?.takeIf { it.isNotBlank() }
                                ?: "SG-LIC-DIAG-4: Native verifier returned no reason (machine=${machineCode.isEmpty()}, result=${result.take(120)})."
                            JSONObject()
                                .put("success", false)
                                .put("error", reason)
                                .toString()
                        }
                    }
                }.getOrElse {
                    JSONObject()
                        .put("success", false)
                        .put("error", "SG-LIC-DIAG-4: native import threw ${it.javaClass.simpleName}: ${it.message}")
                        .toString()
                }
                "clear_license" -> {
                    LicenseVault.clearLicense(applicationContext)
                    "null"
                }
                "sg_ai_chat_completion" -> {
                    val provider = args.optString("provider", "").trim().lowercase()
                    val apiKey = args.optString("apiKey", "")
                        .trim()
                        .trim('"', '\'')
                        .trim()
                        .replace(Regex("(?i)^bearer\\s+"), "")
                        .trim()
                    val model = args.optString("model", "").trim()
                    val prompt = args.optString("prompt", "").trim()
                    val maxTokens = args.optInt("maxTokens", 1600).coerceIn(64, 8192)
                    val tempRaw = args.optDouble("temperature", 0.15)
                    val temperature = if (tempRaw.isFinite()) tempRaw.coerceIn(0.0, 1.0) else 0.15
                    when {
                        provider != "nvidia" && provider != "gemini" ->
                            """{"ok":false,"error":"unsupported_ai_provider"}"""
                        !isValidAiApiKey(apiKey) ->
                            """{"ok":false,"error":"invalid_ai_api_key"}"""
                        !isValidAiModelId(model) || (provider == "gemini" && model.contains('/')) ->
                            """{"ok":false,"error":"invalid_ai_model"}"""
                        prompt.isBlank() || prompt.length > 32_768 ->
                            """{"ok":false,"error":"invalid_ai_prompt"}"""
                        else -> try {
                            aiExec.submit<String> {
                                if (provider == "gemini") {
                                    executeGeminiGenerateContent(apiKey, model, prompt, maxTokens, temperature)
                                } else {
                                    executeNvidiaChatCompletion(apiKey, model, prompt, maxTokens, temperature)
                                }
                            }.get(40, java.util.concurrent.TimeUnit.SECONDS)
                        } catch (error: Exception) {
                            JSONObject()
                                .put("ok", false)
                                .put(
                                    "error",
                                    "${error.javaClass.simpleName}: ${error.message ?: ""}".trim().trimEnd(':')
                                )
                                .toString()
                        }
                    }
                }
                "sg_export_file" -> {
                    val filename = args.optString("filename", "").trim()
                    val mimeType = args.optString("mimeType", "application/octet-stream").trim()
                        .ifBlank { "application/octet-stream" }
                    val base64Data = args.optString("base64Data", "")
                    if (!isValidExportFilename(filename)) {
                        """{"ok":false,"error":"invalid_export_filename"}"""
                    } else if (base64Data.isBlank()) {
                        """{"ok":false,"error":"empty_export_data"}"""
                    } else {
                        try {
                            val bytes = android.util.Base64.decode(base64Data, android.util.Base64.DEFAULT)
                            if (bytes.size > 4 * 1024 * 1024) {
                                """{"ok":false,"error":"export_too_large"}"""
                            } else {
                                val savedPath = exportFileToDownloads(filename, mimeType, bytes)
                                JSONObject()
                                    .put("ok", true)
                                    .put("path", savedPath)
                                    .toString()
                            }
                        } catch (error: Exception) {
                            JSONObject()
                                .put("ok", false)
                                .put("error", error.message ?: error.javaClass.simpleName)
                                .toString()
                        }
                    }
                }
                else -> "null"
            }
        }

        private fun executeJsonPost(
            url: String,
            authHeaderName: String,
            authHeaderValue: String,
            payload: ByteArray
        ): String {
            var conn: java.net.HttpURLConnection? = null
            return try {
                conn = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
                    requestMethod = "POST"
                    instanceFollowRedirects = false
                    connectTimeout = 12_000
                    readTimeout = 35_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty(authHeaderName, authHeaderValue)
                }
                conn.outputStream.use { out ->
                    out.write(payload)
                    out.flush()
                }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val cap = 256 * 1024
                val body = if (stream == null) {
                    ""
                } else {
                    stream.use { input ->
                        val out = java.io.ByteArrayOutputStream()
                        val buf = ByteArray(4096)
                        while (out.size() < cap) {
                            val remaining = cap - out.size()
                            val n = input.read(buf, 0, minOf(buf.size, remaining))
                            if (n <= 0) break
                            out.write(buf, 0, n)
                        }
                        out.toByteArray().toString(Charsets.UTF_8)
                    }
                }
                JSONObject()
                    .put("ok", true)
                    .put("status", code)
                    .put("body", body)
                    .toString()
            } catch (error: Exception) {
                JSONObject()
                    .put("ok", false)
                    .put("error", error.message ?: error.javaClass.simpleName)
                    .toString()
            } finally {
                runCatching { conn?.disconnect() }
            }
        }

        private fun executeGeminiGenerateContent(
            apiKey: String,
            model: String,
            prompt: String,
            maxTokens: Int,
            temperature: Double
        ): String {
            val payload = JSONObject()
                .put(
                    "contents",
                    org.json.JSONArray().put(
                        JSONObject()
                            .put("role", "user")
                            .put(
                                "parts",
                                org.json.JSONArray().put(JSONObject().put("text", prompt))
                            )
                    )
                )
                .put(
                    "generationConfig",
                    JSONObject()
                        .put("temperature", temperature)
                        .put("maxOutputTokens", maxTokens)
                )
                .toString()
                .toByteArray(Charsets.UTF_8)
            val url = "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent"
            return executeJsonPost(url, "x-goog-api-key", apiKey, payload)
        }

        private fun executeNvidiaChatCompletion(
            apiKey: String,
            model: String,
            prompt: String,
            maxTokens: Int,
            temperature: Double
        ): String {
            val payload = JSONObject()
                .put("model", model)
                .put(
                    "messages",
                    org.json.JSONArray().put(
                        JSONObject()
                            .put("role", "user")
                            .put("content", prompt)
                    )
                )
                .put("temperature", temperature)
                .put("max_tokens", maxTokens)
                .put("stream", false)
                .toString()
                .toByteArray(Charsets.UTF_8)
            return executeJsonPost(NVIDIA_CHAT_COMPLETIONS_URL, "Authorization", "Bearer $apiKey", payload)
        }

        private fun exportFileToDownloads(
            filename: String,
            mimeType: String,
            bytes: ByteArray
        ): String {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                runCatching {
                    val resolver = applicationContext.contentResolver
                    val values = android.content.ContentValues().apply {
                        put(android.provider.MediaStore.Downloads.DISPLAY_NAME, filename)
                        put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeType)
                        put(
                            android.provider.MediaStore.Downloads.RELATIVE_PATH,
                            "${android.os.Environment.DIRECTORY_DOWNLOADS}/SoundGig"
                        )
                        put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = resolver.insert(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        values
                    )
                    if (uri != null) {
                        resolver.openOutputStream(uri)?.use { out ->
                            out.write(bytes)
                            out.flush()
                        }
                        values.clear()
                        values.put(android.provider.MediaStore.Downloads.IS_PENDING, 0)
                        resolver.update(uri, values, null, null)
                        return "Downloads/SoundGig/$filename"
                    }
                }.onFailure { e ->
                    Log.w("SoundGig", "MediaStore Downloads export failed: ${e.message}")
                }
            }
            val exportsDir = File(filesDir, "exports")
            if (!exportsDir.exists()) exportsDir.mkdirs()
            File(exportsDir, filename).writeBytes(bytes)
            return "App Storage/exports/$filename"
        }

        private fun runSyncRequest(block: () -> String): String = try {
            syncExec.submit<String> { block() }.get(6, java.util.concurrent.TimeUnit.SECONDS)
        } catch (error: Exception) {
            JSONObject().put("ok", false).put("error", error.javaClass.simpleName).toString()
        }
    }

    private fun downloadAndExtractSoundbankPack(
        packId: String,
        url: String,
        expectedSha256: String,
        repair: Boolean = false
    ) {
        val banksDir = File(filesDir, "banks_v3")
        if (!banksDir.exists()) banksDir.mkdirs()
        val tmpZip = File(banksDir, ".pack_download_tmp.zip")
        val normalizedExpectedSha = expectedSha256.trim()
        try {
            if (normalizedExpectedSha.isNotEmpty() && !isValidSha256Hex(normalizedExpectedSha)) {
                throw SecurityException("Invalid expected SHA-256 checksum format")
            }
            var currentUrl = url
            var conn: java.net.HttpURLConnection? = null
            var hops = 0
            while (true) {
                if (!isAllowedSoundbankUrl(currentUrl)) {
                    throw SecurityException("Disallowed soundbank URL")
                }
                val c = (java.net.URL(currentUrl).openConnection() as java.net.HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 15000
                    readTimeout = 30000
                    requestMethod = "GET"
                }
                activeSoundbankConn.set(c)
                soundbankLastProgressMs.set(System.currentTimeMillis())
                val code = c.responseCode
                if (code in setOf(301, 302, 303, 307, 308)) {
                    val location = c.getHeaderField("Location")
                    activeSoundbankConn.compareAndSet(c, null)
                    c.disconnect()
                    if (hops >= 5) {
                        throw SecurityException("Too many soundbank redirects")
                    }
                    val nextUrl = resolveAllowedSoundbankRedirect(currentUrl, location)
                        ?: throw SecurityException("Disallowed soundbank redirect")
                    currentUrl = nextUrl
                    hops += 1
                    continue
                }
                if (code !in 200..299) {
                    activeSoundbankConn.compareAndSet(c, null)
                    c.disconnect()
                    throw IllegalStateException("HTTP $code")
                }
                conn = c
                break
            }
            val activeConn = conn
            val totalBytes = activeConn.contentLengthLong
            val digest = java.security.MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            activeConn.inputStream.use { input ->
                tmpZip.outputStream().use { out ->
                    val buf = ByteArray(65536)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        downloaded += n
                        soundbankLastProgressMs.set(System.currentTimeMillis())
                        if (totalBytes > 0L) {
                            val pct = ((downloaded * 90L) / totalBytes).toInt().coerceIn(0, 90)
                            soundbankProgressPct.set(pct)
                        }
                    }
                }
            }
            activeSoundbankConn.compareAndSet(activeConn, null)
            activeConn.disconnect()
            if (totalBytes > 0L && downloaded < totalBytes) {
                throw java.io.IOException("Download interrupted (${downloaded / 1048576}/${totalBytes / 1048576} MB)")
            }

            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (normalizedExpectedSha.isNotEmpty() && !actualSha.equals(normalizedExpectedSha, ignoreCase = true)) {
                throw SecurityException("SHA-256 checksum mismatch")
            }

            val extractedFiles = JSONObject()
            java.util.zip.ZipInputStream(tmpZip.inputStream().buffered()).use { zis ->
                while (true) {
                    val entry = zis.nextEntry ?: break
                    soundbankLastProgressMs.set(System.currentTimeMillis())
                    val name = entry.name
                    if (!entry.isDirectory &&
                        name.endsWith(".sgig") &&
                        !name.contains("..") &&
                        !name.contains('/') &&
                        !name.contains('\\')
                    ) {
                        val target = File(banksDir, name)
                        if (repair || !target.exists() || target.length() == 0L) {
                            val part = File(banksDir, "$name.tmp")
                            part.outputStream().use { fos ->
                                zis.copyTo(fos, 65536)
                            }
                            if (!part.renameTo(target)) {
                                target.delete()
                                part.renameTo(target)
                            }
                        }
                        if (target.isFile && target.length() > 0L) {
                            extractedFiles.put(name, target.length())
                        }
                    }
                    zis.closeEntry()
                }
            }

            val safePackId = packId.replace(Regex("[^a-zA-Z0-9_-]"), "")
            if (safePackId.isNotEmpty()) {
                val receiptTmp = File(banksDir, ".pack-$safePackId.json.tmp")
                val receiptFile = File(banksDir, ".pack-$safePackId.json")
                val receiptJson = JSONObject().apply {
                    put("packId", safePackId)
                    put("sha256", actualSha)
                    put("files", extractedFiles)
                }
                receiptTmp.writeText(receiptJson.toString())
                if (!receiptTmp.renameTo(receiptFile)) {
                    receiptFile.delete()
                    receiptTmp.renameTo(receiptFile)
                }
            }

            // Refresh available banks CSV on native engine immediately (union of APK assets + downloaded banks_v3)
            val assetBanks = (assets.list("banks") ?: emptyArray())
                .filter { it.endsWith(".sgig") }
                .map { it.removeSuffix(".sgig") }
            val diskBanks = (banksDir.listFiles { f -> f.isFile && f.name.endsWith(".sgig") } ?: emptyArray())
                .map { it.name.removeSuffix(".sgig") }
            val csv = (assetBanks + diskBanks).toSortedSet().joinToString(",")
            if (csv.isNotEmpty()) {
                NativeAudio.registerAvailableBanks(csv)
            }
            soundbankProgressPct.set(100)
        } catch (t: Throwable) {
            Log.e("SoundGig", "Soundbank pack download failed", t)
            soundbankLastError.set(t.message ?: t.javaClass.simpleName)
        } finally {
            runCatching { activeSoundbankConn.getAndSet(null)?.disconnect() }
            runCatching { if (tmpZip.exists()) tmpZip.delete() }
            soundbankActivePackId.set("")
            soundbankLastProgressMs.set(0L)
            soundbankDownloading.set(false)
        }
    }
}
