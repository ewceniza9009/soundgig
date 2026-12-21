package com.soundgig.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MidiControlFeedbackUnitTest {

    @Test
    fun ccRingPreservesOrderAndMasks7BitValues() {
        val fb = MidiControlFeedback(capacity = 8)
        fb.pushCc(74, 96)
        fb.pushCc(91, 127)
        fb.pushCc(0xFF, 0x85) // masked to 127, 5

        val drained = fb.drainCcs()
        assertEquals(listOf(Pair(74, 96), Pair(91, 127), Pair(127, 5)), drained)
        assertTrue(fb.drainCcs().isEmpty())
    }

    @Test
    fun ccRingDropsOverflowGracefullyWithoutCrashing() {
        val fb = MidiControlFeedback(capacity = 4)
        for (i in 0 until 10) {
            fb.pushCc(20 + i, i * 10)
        }
        val drained = fb.drainCcs()
        assertEquals(4, drained.size)
        assertEquals(Pair(20, 0), drained[0])
        assertEquals(Pair(23, 30), drained[3])
    }

    @Test
    fun sustainAndProgramChangeTakeResetsToUnchanged() {
        val fb = MidiControlFeedback()
        assertEquals(-1, fb.takeSustainEvent())
        assertEquals(-1, fb.takeProgramChange())

        fb.recordSustain(true)
        assertEquals(1, fb.takeSustainEvent())
        assertEquals(-1, fb.takeSustainEvent())

        fb.recordSustain(false)
        assertEquals(0, fb.takeSustainEvent())

        fb.recordProgramChange(12)
        assertEquals(12, fb.takeProgramChange())
        assertEquals(-1, fb.takeProgramChange())
    }

    @Test
    fun resetClearsQueuedEvents() {
        val fb = MidiControlFeedback()
        fb.pushCc(7, 100)
        fb.recordSustain(true)
        fb.recordProgramChange(3)
        fb.reset()

        assertTrue(fb.drainCcs().isEmpty())
        assertEquals(-1, fb.takeSustainEvent())
        assertEquals(-1, fb.takeProgramChange())
    }

    @Test
    fun formatMidiDeviceNameDeduplicatesRepeatedManufacturerAndProduct() {
        assertEquals("USB MIDI", formatMidiDeviceName("USB MIDI USB MIDI", "USB MIDI", "USB MIDI"))
        assertEquals("USB MIDI", formatMidiDeviceName("USB MIDI USB MIDI", null, null))
        assertEquals("USB2.0-MIDI", formatMidiDeviceName("USB2.0-MIDI USB2.0-MIDI", "USB2.0-MIDI", "USB2.0-MIDI"))
        assertEquals("KORG microKEY", formatMidiDeviceName("KORG KORG microKEY", "KORG", "KORG microKEY"))
        assertEquals("Yamaha PSR-SX900", formatMidiDeviceName("Yamaha PSR-SX900", "Yamaha", "PSR-SX900"))
        assertEquals("USB MIDI", formatMidiDeviceName(null, null, null))
        assertEquals("USB MIDI", formatMidiDeviceName("   ", "", ""))
        assertEquals("Roland FP-30X", formatMidiDeviceName(null, "Roland", "FP-30X"))
    }
}
