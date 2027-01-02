package com.soundgig.app

import android.content.Context
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.ConcurrentHashMap

object NativeAudio {
    // Shared ceiling with the Web Audio bus and the Tauri/WASAPI host.
    const val MAX_MASTER_GAIN = 3.4f

    private val bankLocks = ConcurrentHashMap<String, Any>()
    private val SGIG_MAGIC = byteArrayOf('S'.code.toByte(), 'G'.code.toByte(), 'I'.code.toByte(), 'G'.code.toByte(), '0'.code.toByte(), '0'.code.toByte(), '0'.code.toByte(), '1'.code.toByte())

    init {
        System.loadLibrary("soundgig_ffi")
        System.loadLibrary("soundgig_native")
    }

    external fun start(): Boolean
    external fun stop()
    external fun pause()
    external fun resume()
    external fun restartStream(): Boolean
    external fun setRouteConfig(deviceId: Int, sampleRate: Int, burstMode: Int)
    external fun configureAudioRoute(deviceId: Int, sampleRate: Int, burstMode: Int): Boolean
    external fun getStreamDeviceId(): Int
    external fun getBurstMode(): Int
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
    external fun filterCutoffScale(scale: Float, resonance: Float = 0f)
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
    external fun setDroneProfile(profile: Int)
    external fun setSpeakerRelief(enabled: Boolean)
    external fun setPerformance(scaleIdx: Int, scaleRoot: Int, velCurveIdx: Int)
    external fun setArp(
        enabled: Boolean, latch: Boolean, patIdx: Int,
        divIdx: Int, bpm: Float, octaves: Int, gate: Float, swing: Float
    )
    external fun setCueRouting(
        splitMonoCue: Boolean, clickEnabled: Boolean, clickBpm: Float, clickGain: Float
    )
    external fun swapPatchJson(patchJson: String, banksDir: String): Boolean
    external fun registerAvailableBanks(csv: String)
    external fun registerUserBanksDir(dirPath: String)
    external fun listUserBanksJson(): String
    external fun listSf2PresetsJson(path: String): String
    external fun importUserSoundJson(
        srcPath: String, kind: String, bank: Int, program: Int, rootNote: Int, name: String
    ): String
    external fun deleteUserBank(id: String): Boolean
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
    external fun recorderStart(path: String): Boolean
    external fun recorderStop(): Boolean
    external fun androidMachineCode(androidId: String): String
    external fun licenseEntitlementJson(vaultJson: String, machineCode: String, now: Long): String

    /**
     * Pure lazy on-demand bank setup:
     * - Uses a fresh clean versioned directory (`filesDir/banks_v3`) so truncated/corrupt files left
     *   behind by older crashed APKs can NEVER mute patches, and deletes legacy `filesDir/banks` in background.
     * - Registers every bank ID found in the APK assets into C++/Rust (persisted across Oboe stream restarts).
     */
    fun initBanksLazy(context: Context): File {
        val dir = File(context.filesDir, "banks_v3")
        if (!dir.exists()) dir.mkdirs()

        // Clean up legacy `filesDir/banks` directory asynchronously to reclaim storage & remove corrupt files
        val legacyDir = File(context.filesDir, "banks")
        if (legacyDir.exists()) {
            Thread { runCatching { legacyDir.deleteRecursively() } }.start()
        }

        val assetBanks = (context.assets.list("banks") ?: emptyArray())
            .filter { it.endsWith(".sgig") }
            .map { it.removeSuffix(".sgig") }
        val diskBanks = (dir.listFiles { f -> f.isFile && f.name.endsWith(".sgig") } ?: emptyArray())
            .map { it.name.removeSuffix(".sgig") }
        val csv = (assetBanks + diskBanks).toSortedSet().joinToString(",")
        if (csv.isNotEmpty()) {
            registerAvailableBanks(csv)
        }
        return dir
    }

    /**
     * Extracts a single `.sgig` bank from APK assets on-demand with per-bank synchronization,
     * unique temp file, atomic rename, and real `SGIG0001` 8-byte header validation.
     * Instant (0ms) once validly cached on disk.
     */
    fun ensureBankExtracted(context: Context, dir: File, bankId: String, force: Boolean = false): Boolean {
        if (bankId.isBlank()) return false
        val fileName = if (bankId.endsWith(".sgig")) bankId else "$bankId.sgig"
        val lock = bankLocks.computeIfAbsent(fileName) { Any() }
        val apkUpdatedAt = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime
        }.getOrDefault(0L)
        synchronized(lock) {
            val outFile = File(dir, fileName)
            val isFresh = apkUpdatedAt <= 0L || outFile.lastModified() >= apkUpdatedAt
            if (!force && isFresh && outFile.exists() && outFile.length() > 32 && hasValidSgigMagic(outFile)) {
                return true
            }
            return runCatching {
                if (!dir.exists()) dir.mkdirs()
                val tmp = File(dir, "$fileName.${Thread.currentThread().id}.tmp")
                if (tmp.exists()) tmp.delete()
                var copied = 0L
                context.assets.open("banks/$fileName").use { input ->
                    tmp.outputStream().buffered(65536).use { output ->
                        copied = input.copyTo(output, 65536)
                    }
                }
                if (copied <= 32L || !hasValidSgigMagic(tmp)) {
                    tmp.delete()
                    return@runCatching false
                }
                if (outFile.exists()) outFile.delete()
                if (!tmp.renameTo(outFile)) {
                    tmp.copyTo(outFile, overwrite = true)
                    tmp.delete()
                }
                outFile.exists() && outFile.length() == copied
            }.getOrDefault(false)
        }
    }

    private fun hasValidSgigMagic(file: File): Boolean = runCatching {
        if (file.length() < 8) return false
        val hdr = ByteArray(8)
        RandomAccessFile(file, "r").use { it.readFully(hdr) }
        hdr.contentEquals(SGIG_MAGIC)
    }.getOrDefault(false)
}
