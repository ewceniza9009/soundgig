package com.soundgig.app

import android.content.Context
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicIntegerArray

/**
 * Lock-free, bounded MIDI-to-UI control feedback ring for Android.
 * Enqueue (`pushCc`, `recordSustain`, `recordProgramChange`) performs zero heap
 * allocations on the MIDI receiver thread; `drainCcs` runs on the telemetry bridge thread.
 */
internal class MidiControlFeedback(private val capacity: Int = 128) {
    private val ring = AtomicIntegerArray(capacity)
    private val head = AtomicInteger(0)
    private val tail = AtomicInteger(0)
    private val sustainEvent = AtomicInteger(-1)
    private val programChange = AtomicInteger(-1)

    fun pushCc(cc: Int, value: Int) {
        val h = head.get()
        val t = tail.get()
        if (h - t >= capacity) return
        val packed = ((cc and 0x7F) shl 8) or (value and 0x7F)
        ring.set(h % capacity, packed)
        head.lazySet(h + 1)
    }

    fun drainCcs(): List<Pair<Int, Int>> {
        var t = tail.get()
        val h = head.get()
        val count = (h - t).coerceIn(0, capacity)
        if (count == 0) return emptyList()
        val out = ArrayList<Pair<Int, Int>>(count)
        for (i in 0 until count) {
            val packed = ring.get(t % capacity)
            out.add(Pair((packed ushr 8) and 0x7F, packed and 0x7F))
            t += 1
        }
        tail.lazySet(t)
        return out
    }

    fun recordSustain(down: Boolean) {
        sustainEvent.set(if (down) 1 else 0)
    }

    fun takeSustainEvent(): Int = sustainEvent.getAndSet(-1)

    fun recordProgramChange(program: Int) {
        programChange.set(program and 0x7F)
    }

    fun takeProgramChange(): Int = programChange.getAndSet(-1)

    fun reset() {
        tail.set(head.get())
        sustainEvent.set(-1)
        programChange.set(-1)
    }
}

internal fun formatMidiDeviceName(
    rawName: String?,
    manufacturer: String? = null,
    product: String? = null,
): String {
    fun normalize(str: String?): String? =
        str?.trim()?.replace(Regex("\\s+"), " ")?.takeIf { it.isNotEmpty() }

    val raw = normalize(rawName)
    val mfr = normalize(manufacturer)
    val prod = normalize(product)

    val candidate = if (mfr != null && prod != null) {
        if (mfr.equals(prod, ignoreCase = true) && (raw == null || raw.equals("$mfr $prod", ignoreCase = true))) {
            prod
        } else if (prod.startsWith("$mfr ", ignoreCase = true) && (raw == null || raw.equals("$mfr $prod", ignoreCase = true))) {
            prod
        } else {
            raw ?: "$mfr $prod"
        }
    } else {
        raw ?: prod ?: mfr ?: "USB MIDI"
    }

    val tokens = candidate.split(" ")
    if (tokens.size >= 2 && tokens.size % 2 == 0) {
        val half = tokens.size / 2
        val firstHalf = tokens.subList(0, half).joinToString(" ")
        val secondHalf = tokens.subList(half, tokens.size).joinToString(" ")
        if (firstHalf.equals(secondHalf, ignoreCase = true)) {
            return firstHalf
        }
    }
    return candidate
}

class MidiInputManager(
    context: Context,
    private val onActivity: () -> Unit,
    private val onDeviceChanged: (String) -> Unit
) {
    private val midiManager = context.getSystemService(Context.MIDI_SERVICE) as? MidiManager
    private val handler = Handler(Looper.getMainLooper())
    private val openPorts = mutableListOf<MidiOutputPort>()
    internal val feedback = MidiControlFeedback()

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
        feedback.reset()
    }

    private fun openDevice(info: MidiDeviceInfo) {
        if (info.outputPortCount <= 0) return
        val props = info.properties
        val name = formatMidiDeviceName(
            rawName = props.getString(MidiDeviceInfo.PROPERTY_NAME),
            manufacturer = props.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER),
            product = props.getString(MidiDeviceInfo.PROPERTY_PRODUCT),
        )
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
                            feedback.pushCc(cc, val7)
                            when (cc) {
                                1 -> NativeAudio.modWheel(norm)
                                7, 11 -> NativeAudio.expression(norm)
                                64 -> {
                                    val down = val7 >= 64
                                    feedback.recordSustain(down)
                                    NativeAudio.sustain(down)
                                }
                                66 -> NativeAudio.sostenuto(val7 >= 64)
                                67 -> NativeAudio.softPedal(val7 >= 64)
                                74 -> NativeAudio.filterCutoffScale(0.25f + norm * 1.5f)
                                120, 123 -> NativeAudio.panic()
                            }
                        }
                        0xC0 -> if (count >= 2) {
                            val program = msg[offset + 1].toInt() and 0x7F
                            feedback.recordProgramChange(program)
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
