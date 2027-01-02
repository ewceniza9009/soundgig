package com.soundgig.app

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioRouteSelectionUnitTest {

    @Test
    fun pickPreferredSampleRate_prefers48kThen44k1Then96k() {
        assertEquals(48000, MainActivity.pickPreferredSampleRate(intArrayOf(44100, 96000, 48000)))
        assertEquals(44100, MainActivity.pickPreferredSampleRate(intArrayOf(96000, 44100, 192000)))
        assertEquals(96000, MainActivity.pickPreferredSampleRate(intArrayOf(192000, 96000)))
        assertEquals(32000, MainActivity.pickPreferredSampleRate(intArrayOf(32000)))
        assertEquals(0, MainActivity.pickPreferredSampleRate(intArrayOf()))
        assertEquals(0, MainActivity.pickPreferredSampleRate(null))
        assertEquals(0, MainActivity.pickPreferredSampleRate(intArrayOf(-1, 0, 4000, 384000)))
    }

    @Test
    fun sanitizeBurstMode_acceptsOnlyZeroThroughThree() {
        assertEquals(0, MainActivity.sanitizeBurstMode(0))
        assertEquals(1, MainActivity.sanitizeBurstMode(1))
        assertEquals(2, MainActivity.sanitizeBurstMode(2))
        assertEquals(3, MainActivity.sanitizeBurstMode(3))
        assertEquals(0, MainActivity.sanitizeBurstMode(-1))
        assertEquals(0, MainActivity.sanitizeBurstMode(4))
        assertEquals(0, MainActivity.sanitizeBurstMode(128))
    }

    @Test
    fun externalRoutePriority_ranksUsbAboveWiredAboveLineAboveSpeaker() {
        val usb = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_USB_DEVICE)
        val usbHeadset = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_USB_HEADSET)
        val wiredHp = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_WIRED_HEADPHONES)
        val wiredHs = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_WIRED_HEADSET)
        val line = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_LINE_ANALOG)
        val hdmi = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_HDMI)
        val speaker = MainActivity.externalRoutePriority(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)

        assertTrue(usb == usbHeadset)
        assertTrue(usb > wiredHp)
        assertTrue(wiredHp == wiredHs)
        assertTrue(wiredHp > line)
        assertTrue(line == hdmi)
        assertTrue(line > speaker)
        assertEquals(0, speaker)
    }

    @Test
    fun routeLabelAndIdRoundTrip_handlesAutoAndMalformedInput() {
        val usbLabel = MainActivity.formatAudioRouteLabel(
            AudioDeviceInfo.TYPE_USB_DEVICE,
            "  CX31993   USB-C  ",
            42
        )
        assertEquals("USB DAC: CX31993 USB-C (#42)", usbLabel)
        assertEquals(42, MainActivity.parseRouteDeviceId(usbLabel))

        val hpLabel = MainActivity.formatAudioRouteLabel(
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            null,
            7
        )
        assertEquals("Wired Headphones (#7)", hpLabel)
        assertEquals(7, MainActivity.parseRouteDeviceId(hpLabel))

        assertEquals(0, MainActivity.parseRouteDeviceId(MainActivity.AUTO_AUDIO_ROUTE_LABEL))
        assertEquals(0, MainActivity.parseRouteDeviceId(null))
        assertEquals(0, MainActivity.parseRouteDeviceId(""))
        assertEquals(0, MainActivity.parseRouteDeviceId("USB DAC (#0)"))
        assertEquals(0, MainActivity.parseRouteDeviceId("USB DAC (#abc)"))
    }
}
