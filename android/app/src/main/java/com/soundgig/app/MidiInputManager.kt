package com.soundgig.app

import android.content.Context
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper

class MidiInputManager(
    context: Context,
    private val onActivity: () -> Unit,
    private val onDeviceChanged: (String) -> Unit
) {
    private val midiManager = context.getSystemService(Context.MIDI_SERVICE) as? MidiManager
    private val handler = Handler(Looper.getMainLooper())
    private val openPorts = mutableListOf<MidiOutputPort>()

    private val callback = object : MidiManager.DeviceCallback() {
        override fun onDeviceAdded(device: MidiDeviceInfo) = openDevice(device)
        override fun onDeviceRemoved(device: MidiDeviceInfo) {
            onDeviceChanged("No MIDI")
        }
    }

    fun start() {
        val mgr = midiManager ?: return
        mgr.registerDeviceCallback(callback, handler)
        @Suppress("DEPRECATION")
        for (dev in mgr.devices) {
            openDevice(dev)
        }
    }

    fun stop() {
        midiManager?.unregisterDeviceCallback(callback)
        openPorts.forEach { runCatching { it.close() } }
        openPorts.clear()
    }

    private fun openDevice(info: MidiDeviceInfo) {
        if (info.outputPortCount <= 0) return
        val name = info.properties.getString(MidiDeviceInfo.PROPERTY_NAME) ?: "USB MIDI"
        midiManager?.openDevice(info, { device ->
            if (device == null) return@openDevice
            val port = device.openOutputPort(0) ?: return@openDevice
            openPorts.add(port)
            onDeviceChanged(name)
            port.connect(object : MidiReceiver() {
                override fun onSend(msg: ByteArray, offset: Int, count: Int, timestamp: Long) {
                    if (count <= 0) return
                    onActivity()
                    val status = msg[offset].toInt() and 0xF0
                    when (status) {
                        0x90 -> if (count >= 3) {
                            val note = msg[offset + 1].toInt() and 0x7F
                            val vel = msg[offset + 2].toInt() and 0x7F
                            if (vel == 0) NativeAudio.noteOff(note) else NativeAudio.noteOn(note, vel)
                        }
                        0x80 -> if (count >= 3) {
                            NativeAudio.noteOff(msg[offset + 1].toInt() and 0x7F)
                        }
                        0xB0 -> if (count >= 3) {
                            val cc = msg[offset + 1].toInt() and 0x7F
                            val val7 = msg[offset + 2].toInt() and 0x7F
                            val norm = val7 / 127f
                            when (cc) {
                                1 -> NativeAudio.modWheel(norm)
                                7, 11 -> NativeAudio.expression(norm)
                                64 -> NativeAudio.sustain(val7 >= 64)
                                66 -> NativeAudio.sostenuto(val7 >= 64)
                                67 -> NativeAudio.softPedal(val7 >= 64)
                                74 -> NativeAudio.filterCutoffScale(0.25f + norm * 1.5f)
                                120, 123 -> NativeAudio.panic()
                            }
                        }
                        0xE0 -> if (count >= 3) {
                            val lsb = msg[offset + 1].toInt() and 0x7F
                            val msb = msg[offset + 2].toInt() and 0x7F
                            val raw = ((msb shl 7) or lsb) - 8192
                            NativeAudio.pitchBend((raw / 8192f) * 2f)
                        }
                    }
                }
            })
        }, handler)
    }
}
