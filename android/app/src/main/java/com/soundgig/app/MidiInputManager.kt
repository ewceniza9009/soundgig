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

internal interface AndroidMidiSink {
    fun onNoteOn(note: Int, velocity: Int)
    fun onNoteOff(note: Int)
    fun onPolyAftertouch(note: Int, pressure: Int)
    fun onControlChange(cc: Int, value: Int)
    fun onProgramChange(program: Int)
    fun onChannelPressure(pressure: Int)
    fun onPitchBend(semitones: Float)
    fun onSystemRealtime(statusByte: Int)
}

/**
 * Zero-allocation byte-stream MIDI parser matching `soundgig-host::midi_io::MidiStreamParser`.
 * Supports Running Status, multi-message packets, System Real-Time interleaving (`0xF8..0xFF`),
 * SysEx skipping (`0xF0..0xF7`), Poly Aftertouch (`0xA0`), and Channel Pressure (`0xD0`).
 */
internal class AndroidMidiStreamParser {
    private var runningStatus = 0
    private var data0 = 0
    private var dataLen = 0
    private var inSysex = false
    private var sysCommonSkip = 0

    fun reset() {
        runningStatus = 0
        data0 = 0
        dataLen = 0
        inSysex = false
        sysCommonSkip = 0
    }

    private fun expectedDataBytes(status: Int): Int = when (status and 0xF0) {
        0xC0, 0xD0 -> 1
        0x80, 0x90, 0xA0, 0xB0, 0xE0 -> 2
        else -> 0
    }

    fun feed(msg: ByteArray, offset: Int, count: Int, sink: AndroidMidiSink) {
        if (count <= 0 || offset < 0) return
        val end = (offset + count).coerceAtMost(msg.size)
        for (i in offset until end) {
            val b = msg[i].toInt() and 0xFF
            if (b >= 0xF8) {
                sink.onSystemRealtime(b)
                continue
            }
            if (b >= 0xF0) {
                runningStatus = 0
                dataLen = 0
                when (b) {
                    0xF0 -> {
                        inSysex = true
                        sysCommonSkip = 0
                    }
                    0xF7 -> {
                        inSysex = false
                        sysCommonSkip = 0
                    }
                    0xF1, 0xF3 -> {
                        inSysex = false
                        sysCommonSkip = 1
                    }
                    0xF2 -> {
                        inSysex = false
                        sysCommonSkip = 2
                    }
                    else -> {
                        inSysex = false
                        sysCommonSkip = 0
                    }
                }
                continue
            }
            if (b >= 0x80) {
                inSysex = false
                sysCommonSkip = 0
                runningStatus = b
                dataLen = 0
                continue
            }
            if (inSysex) continue
            if (sysCommonSkip > 0) {
                sysCommonSkip -= 1
                continue
            }
            val expected = expectedDataBytes(runningStatus)
            if (expected == 0) continue
            val d = b and 0x7F
            if (expected == 1) {
                dataLen = 0
                when (runningStatus and 0xF0) {
                    0xC0 -> sink.onProgramChange(d)
                    0xD0 -> sink.onChannelPressure(d)
                }
            } else if (dataLen == 0) {
                data0 = d
                dataLen = 1
            } else {
                val d0 = data0
                val d1 = d
                dataLen = 0
                when (runningStatus and 0xF0) {
                    0x80 -> sink.onNoteOff(d0)
                    0x90 -> if (d1 == 0) sink.onNoteOff(d0) else sink.onNoteOn(d0, d1)
                    0xA0 -> sink.onPolyAftertouch(d0, d1)
                    0xB0 -> sink.onControlChange(d0, d1)
                    0xE0 -> {
                        val raw = ((d1 shl 7) or d0) - 8192
                        sink.onPitchBend((raw / 8192f) * 2f)
                    }
                }
            }
        }
    }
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
            val parser = AndroidMidiStreamParser()
            var lastModWheel = 0f
            val sink = object : AndroidMidiSink {
                override fun onNoteOn(note: Int, velocity: Int) = NativeAudio.noteOn(note, velocity)
                override fun onNoteOff(note: Int) = NativeAudio.noteOff(note)
                override fun onPolyAftertouch(note: Int, pressure: Int) {
                    val eff = maxOf(lastModWheel, (pressure / 127f) * 0.55f)
                    NativeAudio.modWheel(eff)
                }
                override fun onChannelPressure(pressure: Int) {
                    val eff = maxOf(lastModWheel, (pressure / 127f) * 0.55f)
                    NativeAudio.modWheel(eff)
                }
                override fun onControlChange(cc: Int, value: Int) {
                    val norm = value / 127f
                    feedback.pushCc(cc, value)
                    when (cc) {
                        1 -> {
                            lastModWheel = norm
                            NativeAudio.modWheel(norm)
                        }
                        7, 11 -> NativeAudio.expression(norm)
                        64 -> {
                            val down = value >= 64
                            feedback.recordSustain(down)
                            NativeAudio.sustain(down)
                        }
                        66 -> NativeAudio.sostenuto(value >= 64)
                        67 -> NativeAudio.softPedal(value >= 64)
                        74 -> NativeAudio.filterCutoffScale(0.25f + norm * 1.5f, 0f)
                        120, 123 -> {
                            lastModWheel = 0f
                            NativeAudio.panic()
                        }
                    }
                }
                override fun onProgramChange(program: Int) = feedback.recordProgramChange(program)
                override fun onPitchBend(semitones: Float) = NativeAudio.pitchBend(semitones)
                override fun onSystemRealtime(statusByte: Int) {
                    // Consumed without disturbing Running Status or pending data bytes.
                }
            }
            port.connect(object : MidiReceiver() {
                override fun onSend(msg: ByteArray, offset: Int, count: Int, timestamp: Long) {
                    if (count <= 0) return
                    onActivity()
                    parser.feed(msg, offset, count, sink)
                }
            })
        }, handler)
    }
}
