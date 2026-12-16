package com.soundgig.app

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Opt-in Android performance/battery sampler.
 *
 * Off by default. Enable per launch with:
 *   adb shell am start -n com.soundgig.app/.MainActivity --ez perf_harness true
 *
 * Samples once per second on a private daemon thread (NOT the audio callback),
 * reads battery and screen state from Android APIs and render stats from the
 * existing native telemetry bridge, and emits stable logcat lines:
 *   SOUNDGIG_PERF        one line per sample
 *   SOUNDGIG_PERF_SUMMARY session_start + final JSON summary
 *
 * No new permissions, no wake lock, no WebView/bridge command, no gain/limiter/
 * soft-clip or DSP change. See docs/android-perf-battery-harness.md.
 */
object PerfSampler {
    const val INTENT_EXTRA = "perf_harness"

    private const val TAG_SAMPLE = "SOUNDGIG_PERF"
    private const val TAG_SUMMARY = "SOUNDGIG_PERF_SUMMARY"
    private const val INTERVAL_MS = 1000L

    private val enabled = AtomicBoolean(false)
    private val foreground = AtomicBoolean(true)
    @Volatile
    private var accumulator = PerfSessionAccumulator()

    private var appContext: Context? = null
    private var battery: BatteryManager? = null
    private var power: PowerManager? = null
    private var executor: ScheduledExecutorService? = null
    private var startedAtMs = 0L

    fun startIfRequested(context: Context, intent: Intent?) {
        if (intent?.getBooleanExtra(INTENT_EXTRA, false) == true) start(context)
    }

    fun start(context: Context) {
        if (!enabled.compareAndSet(false, true)) return
        accumulator = PerfSessionAccumulator()
        appContext = context.applicationContext
        battery = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        startedAtMs = SystemClock.elapsedRealtime()
        foreground.set(true)
        executor = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "soundgig-perf-sampler").apply { isDaemon = true }
        }.also {
            it.scheduleAtFixedRate({ sample() }, INTERVAL_MS, INTERVAL_MS, TimeUnit.MILLISECONDS)
        }
        Log.i(TAG_SUMMARY, "session_start intervalMs=$INTERVAL_MS")
    }

    /** MainActivity flips this on its foreground transitions so background time is not counted. */
    fun setForeground(value: Boolean) {
        foreground.set(value)
    }

    fun stop() {
        if (!enabled.getAndSet(false)) return
        executor?.shutdownNow()
        executor = null
        Log.i(TAG_SUMMARY, accumulator.summary(INTERVAL_MS).toJson())
        battery = null
        power = null
        appContext = null
    }

    private fun sample() {
        if (!enabled.get() || !foreground.get()) return

        val sticky = appContext?.let { ctx ->
            runCatching {
                ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            }.getOrNull()
        }
        val level = sticky?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = sticky?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        val pct = if (level >= 0 && scale > 0) level * 100f / scale else null
        val tempTenths = sticky?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
        val tempC = if (tempTenths > 0) tempTenths / 10f else null
        val charging = if (sticky != null) {
            sticky.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
        } else {
            null
        }
        val currentRaw = runCatching {
            battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)
        }.getOrNull() ?: Int.MIN_VALUE
        val currentMa = if (currentRaw != Int.MIN_VALUE) currentRaw / 1000f else null

        val tel = runCatching { JSONObject(NativeAudio.getTelemetryJson()) }.getOrNull()
        val sample = PerfSample(
            elapsedMs = SystemClock.elapsedRealtime() - startedAtMs,
            batteryPct = pct,
            batteryCurrentMa = currentMa,
            batteryTempC = tempC,
            charging = charging,
            screenInteractive = runCatching { power?.isInteractive }.getOrNull(),
            renderUs = intField(tel, "renderUs"),
            sampleRate = intField(tel, "sampleRate"),
            bufferFrames = intField(tel, "bufferFrames"),
            activeVoices = intField(tel, "activeVoices"),
            ramMb = floatField(tel, "ramMb"),
            aaAudio = if (tel != null && tel.has("audioDevice")) {
                tel.optString("audioDevice").contains("AAudio", ignoreCase = true)
            } else {
                null
            },
        )
        accumulator.add(sample)
        Log.i(TAG_SAMPLE, formatPerfSampleLine(sample))
    }

    private fun intField(t: JSONObject?, key: String): Int? =
        if (t != null && t.has(key)) t.optInt(key) else null

    private fun floatField(t: JSONObject?, key: String): Float? =
        if (t != null && t.has(key)) {
            runCatching { t.optDouble(key).toFloat() }.getOrNull()?.takeIf { it.isFinite() }
        } else {
            null
        }
}
