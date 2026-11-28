package com.soundgig.app

import android.content.Context
import java.io.File

object NativeAudio {
    init {
        System.loadLibrary("soundgig_ffi")
        System.loadLibrary("soundgig_native")
    }

    external fun start(): Boolean
    external fun stop()
    external fun getLatencyMs(): Float
    external fun getSampleRate(): Int
    external fun getBufferFrames(): Int
    external fun getRenderUs(): Int
    external fun isAAudio(): Boolean
    external fun noteOn(note: Int, vel: Int)
    external fun noteOff(note: Int)
    external fun sustain(down: Boolean)
    external fun sostenuto(down: Boolean)
    external fun softPedal(down: Boolean)
    external fun modWheel(amount: Float)
    external fun expression(amount: Float)
    external fun filterCutoffScale(scale: Float)
    external fun pitchBend(semitones: Float)
    external fun panic()
    external fun setMasterVolume(gain: Float)
    external fun setFx(
        drive: Float, tremDepth: Float, tremHz: Float, chorus: Float,
        delayMix: Float, delayMs: Float, delayFb: Float,
        reverbMix: Float, reverbDecay: Float, width: Float, master: Float
    )
    external fun setFxJson(fxJson: String): Boolean
    external fun setDrone(enabled: Boolean, root: Int, vol: Float, brightness: Float)
    external fun setPerformance(scaleIdx: Int, scaleRoot: Int, velCurveIdx: Int)
    external fun setArp(
        enabled: Boolean, latch: Boolean, patIdx: Int,
        divIdx: Int, bpm: Float, octaves: Int, gate: Float
    )
    external fun swapPatchJson(patchJson: String, banksDir: String): Boolean
    external fun registerAvailableBanks(csv: String)
    external fun resolveBanksForPatch(payloadJson: String): String
    external fun resolveBankForInst(inst: String): String
    external fun syncStudioPatch(payloadJson: String, banksDir: String): Boolean
    external fun playBankNote(inst: String, note: Int, vel: Int, gain: Float, banksDir: String): Boolean
    external fun stopBankNote(note: Int)
    external fun stopOneShots()
    external fun trimCache(targetMb: Int)
    external fun getActiveVoices(): Int
    external fun getTelemetryJson(): String
    external fun looperRecPlay()
    external fun looperStop()
    external fun looperClear()
    external fun looperVolume(volume: Float)
    external fun looperState(): Int

    /**
     * Pure lazy on-demand bank setup: registers all 342 bank IDs in Rust once (zero `read_dir` on switch)
     * and extracts ONLY the 4 flagship banks on first launch—NEVER floods flash storage with 2.36 GB of writes!
     */
    fun initBanksLazy(context: Context): File {
        val dir = File(context.filesDir, "banks")
        if (!dir.exists()) dir.mkdirs()

        val assetList = context.assets.list("banks") ?: emptyArray()
        val csv = assetList
            .filter { it.endsWith(".sgig") }
            .joinToString(",") { it.removeSuffix(".sgig") }
        if (csv.isNotEmpty()) {
            registerAvailableBanks(csv)
        }
        return dir
    }

    /**
     * Extracts a single `.sgig` bank from APK assets on-demand if not yet present in `filesDir/banks`.
     * Instant (0ms) once cached on disk.
     */
    fun ensureBankExtracted(context: Context, dir: File, bankId: String) {
        if (bankId.isBlank()) return
        val fileName = if (bankId.endsWith(".sgig")) bankId else "$bankId.sgig"
        val outFile = File(dir, fileName)
        if (outFile.exists() && outFile.length() > 0) return
        runCatching {
            val tmp = File(dir, "$fileName.tmp")
            context.assets.open("banks/$fileName").use { input ->
                tmp.outputStream().buffered(65536).use { output ->
                    input.copyTo(output, 65536)
                }
            }
            tmp.renameTo(outFile)
        }
    }
}
