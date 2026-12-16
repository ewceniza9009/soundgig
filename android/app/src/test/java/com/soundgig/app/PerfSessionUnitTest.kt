package com.soundgig.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** JVM unit tests for the opt-in Android perf/battery aggregation (no emulator required). */
class PerfSessionUnitTest {

    @Test
    fun emptySession_producesZeroSummaryAndNullFields() {
        val summary = PerfSessionAccumulator().summary(1000L)
        assertEquals(0, summary.sampleCount)
        assertEquals(0L, summary.durationMs)
        assertEquals(0L, summary.screenOnMs)
        assertNull(summary.batteryDropPct)
        assertEquals("null", JSONObjectField(summary.toJson(), "aaAudio"))
    }

    @Test
    fun accumulator_computesDeltasAveragesAndScreenOnTime() {
        val acc = PerfSessionAccumulator()
        acc.add(
            PerfSample(
                elapsedMs = 0L,
                batteryPct = 80f,
                batteryCurrentMa = -400f,
                renderUs = 100,
                activeVoices = 4,
                screenInteractive = true,
                sampleRate = 48000,
                bufferFrames = 288,
                aaAudio = true,
            )
        )
        acc.add(
            PerfSample(
                elapsedMs = 1000L,
                batteryPct = 79f,
                batteryCurrentMa = -600f,
                renderUs = 300,
                activeVoices = 12,
                screenInteractive = true,
                sampleRate = 48000,
                bufferFrames = 288,
                aaAudio = true,
            )
        )
        acc.add(
            PerfSample(
                elapsedMs = 2000L,
                batteryPct = 78.5f,
                batteryCurrentMa = -200f,
                renderUs = 200,
                activeVoices = 8,
                screenInteractive = false,
                sampleRate = 48000,
                bufferFrames = 288,
                aaAudio = true,
            )
        )

        val s = acc.summary(1000L)
        assertEquals(3, s.sampleCount)
        assertEquals(2000L, s.durationMs)
        assertEquals(2000L, s.screenOnMs)
        assertEquals(80f, s.batteryStartPct!!, 0.001f)
        assertEquals(78.5f, s.batteryEndPct!!, 0.001f)
        assertEquals(1.5f, s.batteryDropPct!!, 0.001f)
        assertEquals(-400f, s.currentMaAvg!!, 0.001f)
        assertEquals(-600f, s.currentMaMin!!, 0.001f)
        assertEquals(-200f, s.currentMaMax!!, 0.001f)
        assertEquals(200f, s.renderUsAvg!!, 0.001f)
        assertEquals(300, s.renderUsMax)
        assertEquals(12, s.peakVoices)
        assertEquals(48000, s.sampleRate)
        assertEquals(288, s.bufferFrames)
        assertEquals(true, s.aaAudio)
    }

    @Test
    fun summaryJson_containsStableKeysAndNumbers() {
        val acc = PerfSessionAccumulator()
        acc.add(
            PerfSample(
                elapsedMs = 0L,
                batteryPct = 50f,
                batteryCurrentMa = -100f,
                screenInteractive = true,
                aaAudio = false,
            )
        )
        val json = acc.summary(1000L).toJson()
        assertTrue(json.contains("\"sampleCount\":1"))
        assertTrue(json.contains("\"batteryPct\"") == false) // summary uses start/end, not per-sample
        assertTrue(json.contains("\"batteryStartPct\":50.00"))
        assertTrue(json.contains("\"aaAudio\":false"))
        assertTrue(Regex("^\\{.*\\}\$").matches(json))
    }

    @Test
    fun formatSampleLine_marksMissingFieldsAsNa() {
        val line = formatPerfSampleLine(PerfSample(elapsedMs = 1234L))
        assertTrue(line.startsWith("elapsedMs=1234 "))
        assertTrue(line.contains("batteryPct=na"))
        assertTrue(line.contains("renderUs=na"))
        assertTrue(line.contains("aaudio=na"))
        assertTrue(line.split(' ').size == 12)
    }

    /** Minimal field reader so tests do not need org.json (Android-only). */
    private fun JSONObjectField(json: String, key: String): String {
        val match = Regex("\"$key\":([^,}]+)").find(json) ?: return "missing"
        return match.groupValues[1]
    }
}
