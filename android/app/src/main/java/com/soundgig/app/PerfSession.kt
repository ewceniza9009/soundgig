package com.soundgig.app

import java.util.Locale

/**
 * Pure aggregation for the opt-in Android performance/battery harness.
 *
 * This file intentionally has no Android framework dependencies so the JVM unit
 * tests exercise the same math the device sampler uses. It is NOT on the
 * real-time audio path: samples are produced at 1 Hz on a control-plane thread.
 */
data class PerfSample(
    val elapsedMs: Long,
    val batteryPct: Float? = null,
    val batteryCurrentMa: Float? = null,
    val batteryTempC: Float? = null,
    val charging: Boolean? = null,
    val screenInteractive: Boolean? = null,
    val renderUs: Int? = null,
    val sampleRate: Int? = null,
    val bufferFrames: Int? = null,
    val activeVoices: Int? = null,
    val ramMb: Float? = null,
    val aaAudio: Boolean? = null,
)

private fun Float?.fmt(): String = this?.let { String.format(Locale.US, "%.2f", it) } ?: "na"
private fun Int?.fmt(): String = this?.toString() ?: "na"
private fun Boolean?.fmt(): String = this?.toString() ?: "na"

private fun Collection<Float>.floatMeanOrNull(): Float? =
    if (isEmpty()) null else (sum() / size)

private fun Collection<Int>.intMeanOrNull(): Float? =
    if (isEmpty()) null else (sum().toDouble() / size).toFloat()

/** One stable, parseable logcat line per sample (tag: SOUNDGIG_PERF). */
fun formatPerfSampleLine(s: PerfSample): String = listOf(
    "elapsedMs=${s.elapsedMs}",
    "batteryPct=${s.batteryPct.fmt()}",
    "currentMa=${s.batteryCurrentMa.fmt()}",
    "tempC=${s.batteryTempC.fmt()}",
    "charging=${s.charging.fmt()}",
    "screen=${s.screenInteractive.fmt()}",
    "renderUs=${s.renderUs.fmt()}",
    "sr=${s.sampleRate.fmt()}",
    "buf=${s.bufferFrames.fmt()}",
    "voices=${s.activeVoices.fmt()}",
    "ramMb=${s.ramMb.fmt()}",
    "aaudio=${s.aaAudio.fmt()}",
).joinToString(" ")

data class PerfSessionSummary(
    val sampleCount: Int,
    val durationMs: Long,
    val screenOnMs: Long,
    val batteryStartPct: Float?,
    val batteryEndPct: Float?,
    val batteryDropPct: Float?,
    val currentMaAvg: Float?,
    val currentMaMin: Float?,
    val currentMaMax: Float?,
    val renderUsAvg: Float?,
    val renderUsMax: Int?,
    val peakVoices: Int?,
    val sampleRate: Int?,
    val bufferFrames: Int?,
    val aaAudio: Boolean?,
) {
    /** Compact JSON for the SOUNDGIG_PERF_SUMMARY logcat line. Numbers/booleans/null only. */
    fun toJson(): String {
        fun f(v: Float?) = v?.let { String.format(Locale.US, "%.2f", it) } ?: "null"
        fun i(v: Int?) = v?.toString() ?: "null"
        fun b(v: Boolean?) = v?.toString() ?: "null"
        return "{" +
            "\"sampleCount\":$sampleCount," +
            "\"durationMs\":$durationMs," +
            "\"screenOnMs\":$screenOnMs," +
            "\"batteryStartPct\":${f(batteryStartPct)}," +
            "\"batteryEndPct\":${f(batteryEndPct)}," +
            "\"batteryDropPct\":${f(batteryDropPct)}," +
            "\"currentMaAvg\":${f(currentMaAvg)}," +
            "\"currentMaMin\":${f(currentMaMin)}," +
            "\"currentMaMax\":${f(currentMaMax)}," +
            "\"renderUsAvg\":${f(renderUsAvg)}," +
            "\"renderUsMax\":${i(renderUsMax)}," +
            "\"peakVoices\":${i(peakVoices)}," +
            "\"sampleRate\":${i(sampleRate)}," +
            "\"bufferFrames\":${i(bufferFrames)}," +
            "\"aaAudio\":${b(aaAudio)}" +
            "}"
    }

    companion object {
        val EMPTY = PerfSessionSummary(
            sampleCount = 0,
            durationMs = 0L,
            screenOnMs = 0L,
            batteryStartPct = null,
            batteryEndPct = null,
            batteryDropPct = null,
            currentMaAvg = null,
            currentMaMin = null,
            currentMaMax = null,
            renderUsAvg = null,
            renderUsMax = null,
            peakVoices = null,
            sampleRate = null,
            bufferFrames = null,
            aaAudio = null,
        )
    }
}

class PerfSessionAccumulator {
    private val samples = ArrayList<PerfSample>()
    private val guard = Any()

    fun add(sample: PerfSample) = synchronized(guard) { samples.add(sample) }

    val count: Int get() = synchronized(guard) { samples.size }

    fun summary(intervalMs: Long): PerfSessionSummary = synchronized(guard) {
        if (samples.isEmpty()) return@synchronized PerfSessionSummary.EMPTY
        val step = intervalMs.coerceAtLeast(0)
        val pcts = samples.mapNotNull { it.batteryPct }
        val currents = samples.mapNotNull { it.batteryCurrentMa }
        val renders = samples.mapNotNull { it.renderUs }
        val voices = samples.mapNotNull { it.activeVoices }
        val last = samples.last()
        PerfSessionSummary(
            sampleCount = samples.size,
            durationMs = last.elapsedMs - samples.first().elapsedMs,
            screenOnMs = samples.count { it.screenInteractive == true }.toLong() * step,
            batteryStartPct = pcts.firstOrNull(),
            batteryEndPct = pcts.lastOrNull(),
            batteryDropPct = if (pcts.size >= 2) pcts.first() - pcts.last() else null,
            currentMaAvg = currents.floatMeanOrNull(),
            currentMaMin = currents.minOrNull(),
            currentMaMax = currents.maxOrNull(),
            renderUsAvg = renders.intMeanOrNull(),
            renderUsMax = renders.maxOrNull(),
            peakVoices = voices.maxOrNull(),
            sampleRate = last.sampleRate,
            bufferFrames = last.bufferFrames,
            aaAudio = last.aaAudio,
        )
    }
}
