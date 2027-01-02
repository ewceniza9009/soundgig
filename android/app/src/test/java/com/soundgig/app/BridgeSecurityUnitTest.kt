package com.soundgig.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/**
 * JVM unit tests for Android WebView bridge security invariants (S-3).
 *
 * Runs on every push and PR via `./gradlew -p android lint test` without requiring an emulator.
 */
class BridgeSecurityUnitTest {

    @Test
    fun licenseVault_normalizeLicenseJson_toleratesWhitespaceAndMissingPadding() {
        val token = "eyJhIjoxfQ"
        val withWhitespace = "${token.take(6)} \n${token.drop(6)}"
        val normalized = LicenseVault.normalizeLicenseJson(withWhitespace)
        assertEquals("{\"a\":1}", normalized)
        assertEquals("", LicenseVault.normalizeLicenseJson("!!!"))
    }

    @Test
    fun originAllowList_acceptsTrustedStudioAssetOrigin() {
        assertTrue(
            MainActivity.isTrustedStudioOrigin(
                "https://appassets.androidplatform.net/assets/studio/index.html"
            )
        )
        assertTrue(
            MainActivity.isTrustedStudioOrigin(
                "https://appassets.androidplatform.net/assets/studio/app.html?view=stage"
            )
        )
        assertTrue(
            MainActivity.isTrustedAssetUrl(
                "https://appassets.androidplatform.net/assets/studio/assets/index.js"
            )
        )
    }

    @Test
    fun originAllowList_rejectsUntrustedSchemesOriginsAndTraversal() {
        val rejectedOrigins = listOf(
            null,
            "",
            "   ",
            "file:///etc/passwd",
            "file:///android_asset/studio/index.html",
            "http://evil.com",
            "http://evil.com/assets/studio/index.html",
            "https://evil.com/assets/studio/index.html",
            "http://appassets.androidplatform.net/assets/studio/index.html",
            "https://appassets.androidplatform.net.evil.com/assets/studio/index.html",
            "https://appassets.androidplatform.net/assets/other/index.html",
            "https://appassets.androidplatform.net/assets/studio/../banks/secret.sgig",
            "https://appassets.androidplatform.net/assets/studio/%2e%2e/banks/secret.sgig",
            "https://appassets.androidplatform.net/assets/studio/%2E%2E%2Fbanks/secret.sgig",
            "https://appassets.androidplatform.net/assets/studio/%5cindex.html",
            "https://appassets.androidplatform.net/assets/studio/index.html%00.png",
            "https://appassets.androidplatform.net/assets/studio\\index.html",
            "javascript:alert(1)",
            "javascript:__SOUNDGIG_ANDROID__.invoke('sg_panic', null)",
            "data:text/html,<script>alert(1)</script>",
            "about:blank"
        )
        for (origin in rejectedOrigins) {
            assertFalse("Origin must be rejected: $origin", MainActivity.isTrustedStudioOrigin(origin))
        }

        val rejectedAssetUrls = listOf(
            null,
            "",
            "file:///android_asset/studio/index.html",
            "http://evil.com/assets/studio/index.js",
            "https://appassets.androidplatform.net/assets/../AndroidManifest.xml",
            "https://appassets.androidplatform.net/assets/studio\\escape.js",
            "javascript:void(0)"
        )
        for (assetUrl in rejectedAssetUrls) {
            assertFalse("Asset URL must be rejected: $assetUrl", MainActivity.isTrustedAssetUrl(assetUrl))
        }
    }

    @Test
    fun commandAllowList_acceptsDocumentedCommandsAndRejectsUnknowns() {
        assertEquals(51, MainActivity.ALLOWED_COMMANDS.size)
        for (cmd in MainActivity.ALLOWED_COMMANDS) {
            assertTrue("Expected command to be allowed: $cmd", MainActivity.isAllowedCommand(cmd))
        }
        assertTrue("Export file command must be allowed", MainActivity.isAllowedCommand("sg_export_file"))
        assertTrue(MainActivity.isValidExportFilename("SoundGig-GigBackup-2027-01-02.sgbackup.json"))
        assertFalse(MainActivity.isValidExportFilename("../evil.json"))
        assertFalse(MainActivity.isValidExportFilename("a/b.json"))
        assertTrue("AI chat completion command must be allowed", MainActivity.isAllowedCommand("sg_ai_chat_completion"))
        assertTrue(MainActivity.isValidAiModelId("nvidia/nemotron-3.5-lightning-30b-a3b"))
        assertTrue(MainActivity.isValidAiModelId("google/gemma-3-12b-it"))
        assertTrue(MainActivity.isValidAiModelId("gemini-flash-lite-latest"))
        assertTrue(MainActivity.isValidAiModelId("gemini-3.8-flash"))
        assertFalse(MainActivity.isValidAiModelId("../bad"))
        assertFalse(MainActivity.isValidAiModelId("bad model"))
        assertTrue(MainActivity.isValidAiApiKey("nvapi-valid-key-123"))
        assertFalse(MainActivity.isValidAiApiKey("nvapi-bad\r\nX-Test: 1"))
        assertFalse(MainActivity.isValidAiApiKey("nvapi-bad\u0000"))
        assertTrue("Speaker relief command must be allowed", MainActivity.isAllowedCommand("sg_set_speaker_relief"))
        assertTrue("Soundbank status command must be allowed", MainActivity.isAllowedCommand("sg_soundbank_status"))
        assertTrue("Soundbank download command must be allowed", MainActivity.isAllowedCommand("sg_download_soundbank_pack"))
        assertTrue(
            "Official soundbank release URL must be allowed",
            MainActivity.isAllowedSoundbankUrl("https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/manifest.json")
        )
        assertFalse(
            "Untrusted soundbank URL must be rejected",
            MainActivity.isAllowedSoundbankUrl("https://evil.com/soundbanks.zip")
        )
        assertEquals(
            "https://objects.githubusercontent.com/github-production-release-asset-123/pack.zip",
            MainActivity.resolveAllowedSoundbankRedirect(
                "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/pack.zip",
                "https://objects.githubusercontent.com/github-production-release-asset-123/pack.zip"
            )
        )
        val signedReleaseAssetsRedirect =
            "https://release-assets.githubusercontent.com/github-production-release-asset/1475254733/abc?rsct=application%2Foctet-stream&sig=EiKLQUmSCRyUX9%2Fw1wZ%3D&response-content-type=application%2Foctet-stream"
        assertEquals(
            signedReleaseAssetsRedirect,
            MainActivity.resolveAllowedSoundbankRedirect(
                "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/manifest.json",
                signedReleaseAssetsRedirect
            )
        )
        val signedGithubReleasesRedirect =
            "https://github-releases.githubusercontent.com/1475254733/pack.zip?rsct=application%2Foctet-stream&sig=abc%2Fdef%3D"
        assertEquals(
            signedGithubReleasesRedirect,
            MainActivity.resolveAllowedSoundbankRedirect(
                "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/pack.zip",
                signedGithubReleasesRedirect
            )
        )
        assertFalse(
            "Path traversal encoded in URL path must still be rejected",
            MainActivity.isAllowedSoundbankUrl("https://release-assets.githubusercontent.com/%2e%2e/secret")
        )
        assertFalse(
            "Encoded slash in URL path must still be rejected",
            MainActivity.isAllowedSoundbankUrl("https://release-assets.githubusercontent.com/a%2Fb/pack.zip")
        )
        assertFalse(
            "Null byte in query string must still be rejected",
            MainActivity.isAllowedSoundbankUrl("https://release-assets.githubusercontent.com/pack.zip?x=%00")
        )
        assertFalse(
            "Untrusted GitHub repo release URL must be rejected",
            MainActivity.isAllowedSoundbankUrl("https://github.com/other/repo/releases/download/v1/x.zip")
        )
        assertEquals(
            null,
            MainActivity.resolveAllowedSoundbankRedirect(
                "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/pack.zip",
                "https://evil.example/pack.zip"
            )
        )
        assertEquals(
            null,
            MainActivity.resolveAllowedSoundbankRedirect(
                "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/pack.zip",
                "http://objects.githubusercontent.com/pack.zip"
            )
        )
        assertTrue(MainActivity.isValidSha256Hex("a".repeat(64)))
        assertFalse(MainActivity.isValidSha256Hex("a".repeat(63)))
        assertFalse(MainActivity.isValidSha256Hex("z".repeat(64)))
        assertTrue("Performance command must be allowed", MainActivity.isAllowedCommand("sg_set_performance"))
        assertTrue("Arp command must be allowed", MainActivity.isAllowedCommand("sg_set_arp"))
        assertTrue("Cue routing command must be allowed", MainActivity.isAllowedCommand("sg_set_cue_routing"))
        assertTrue("Recorder toggle command must be allowed", MainActivity.isAllowedCommand("sg_recorder_toggle"))
        assertTrue("Share recording command must be allowed", MainActivity.isAllowedCommand("sg_share_recording"))
        assertTrue("Cache trim command must be allowed", MainActivity.isAllowedCommand("sg_trim_cache"))
        assertTrue("Media playback state command must be allowed", MainActivity.isAllowedCommand("sg_media_playback_state"))
        assertTrue("Orientation mode command must be allowed", MainActivity.isAllowedCommand("sg_set_orientation_mode"))
        for (cmd in listOf("sg_list_user_banks", "sg_pick_user_sound", "sg_import_user_sound", "sg_delete_user_bank")) {
            assertTrue("User sound import command must be allowed: $cmd", MainActivity.isAllowedCommand(cmd))
        }
        for (cmd in listOf("get_machine_code", "get_entitlement", "import_license_code", "clear_license")) {
            assertTrue("Offline licensing command must be allowed: $cmd", MainActivity.isAllowedCommand(cmd))
        }

        val rejectedCommands = listOf(
            null,
            "",
            " ",
            "sg_exec",
            "sg_read_file",
            "sg_write_file",
            "sg_shell",
            "SG_NOTE_ON",
            "sg_note_on ",
            " sg_note_on",
            "has_feature",
            "import_license_file",
            "__proto__",
            "constructor"
        )
        for (cmd in rejectedCommands) {
            assertFalse("Unknown command must be rejected: $cmd", MainActivity.isAllowedCommand(cmd))
        }
    }

    private fun wavWithSmpl(unity: Int?): java.io.File {
        val fmt = java.nio.ByteBuffer.allocate(16).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .putShort(1).putShort(1).putInt(48000).putInt(96000).putShort(2).putShort(16).array()
        val data = ByteArray(64)
        val out = java.io.ByteArrayOutputStream()
        fun chunk(id: String, body: ByteArray) {
            out.write(id.toByteArray(Charsets.US_ASCII))
            out.write(java.nio.ByteBuffer.allocate(4).order(java.nio.ByteOrder.LITTLE_ENDIAN).putInt(body.size).array())
            out.write(body)
        }
        chunk("fmt ", fmt)
        chunk("data", data)
        if (unity != null) {
            val smpl = java.nio.ByteBuffer.allocate(36).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            smpl.putInt(12, unity)
            chunk("smpl", smpl.array())
        }
        val body = out.toByteArray()
        val riff = java.io.ByteArrayOutputStream()
        riff.write("RIFF".toByteArray(Charsets.US_ASCII))
        riff.write(java.nio.ByteBuffer.allocate(4).order(java.nio.ByteOrder.LITTLE_ENDIAN).putInt(body.size + 4).array())
        riff.write("WAVE".toByteArray(Charsets.US_ASCII))
        riff.write(body)
        return java.io.File.createTempFile("sg_wav_test", ".wav").apply {
            deleteOnExit()
            writeBytes(riff.toByteArray())
        }
    }

    @Test
    fun wavUnityNote_readsSmplRootAndIgnoresUnset() {
        assertEquals(33, MainActivity.wavUnityNote(wavWithSmpl(33)))
        assertEquals(127, MainActivity.wavUnityNote(wavWithSmpl(127)))
        assertEquals(null, MainActivity.wavUnityNote(wavWithSmpl(0)))
        assertEquals(null, MainActivity.wavUnityNote(wavWithSmpl(200)))
        assertEquals(null, MainActivity.wavUnityNote(wavWithSmpl(null)))
        val junk = java.io.File.createTempFile("sg_junk", ".wav").apply {
            deleteOnExit()
            writeBytes("not a wav".toByteArray())
        }
        assertEquals(null, MainActivity.wavUnityNote(junk))
    }

    @Test
    fun payloadSizeLimits_enforcePatchFxAndBridgeArgsCeilings() {
        assertTrue(MainActivity.isArgsSizeAllowed(null))
        assertTrue(MainActivity.isArgsSizeAllowed(""))
        assertTrue(MainActivity.isArgsSizeAllowed("a".repeat(MainActivity.MAX_BRIDGE_ARGS_LEN)))
        assertFalse(MainActivity.isArgsSizeAllowed("a".repeat(MainActivity.MAX_BRIDGE_ARGS_LEN + 1)))
        assertTrue(MainActivity.isArgsSizeAllowed("a".repeat(MainActivity.MAX_SYNC_JSON_LEN), "sg_sync_peer_send"))
        assertFalse(MainActivity.isArgsSizeAllowed("a".repeat(MainActivity.MAX_SYNC_JSON_LEN + 1), "sg_sync_peer_send"))
        assertFalse(MainActivity.isArgsSizeAllowed("a".repeat(MainActivity.MAX_BRIDGE_ARGS_LEN + 1), "sg_sync_patch"))

        assertFalse(MainActivity.isPatchPayloadSizeAllowed(null))
        assertTrue(MainActivity.isPatchPayloadSizeAllowed("p".repeat(MainActivity.MAX_PATCH_JSON_LEN)))
        assertFalse(MainActivity.isPatchPayloadSizeAllowed("p".repeat(MainActivity.MAX_PATCH_JSON_LEN + 1)))

        assertFalse(MainActivity.isFxPayloadSizeAllowed(null))
        assertTrue(MainActivity.isFxPayloadSizeAllowed("f".repeat(MainActivity.MAX_FX_JSON_LEN)))
        assertFalse(MainActivity.isFxPayloadSizeAllowed("f".repeat(MainActivity.MAX_FX_JSON_LEN + 1)))
    }

    @Test
    fun clampingInvariants_handleNanInfinityAndOutOfRangeValues() {
        // Non-finite floats must always fall back safely
        assertEquals(0f, MainActivity.clampFinite(Float.NaN, -24f, 24f, 0f), 0f)
        assertEquals(0f, MainActivity.clampFinite(Float.POSITIVE_INFINITY, -24f, 24f, 0f), 0f)
        assertEquals(0f, MainActivity.clampFinite(Float.NEGATIVE_INFINITY, -24f, 24f, 0f), 0f)
        assertEquals(1f, MainActivity.clampFinite(Float.NaN, 0.05f, 4f, 1f), 0f)
        assertEquals(0.92f, MainActivity.clampFinite(Float.POSITIVE_INFINITY, 0f, 2f, 0.92f), 0f)

        // Finite out-of-range floats clamp strictly to bounds
        assertEquals(-24f, MainActivity.clampFinite(-999f, -24f, 24f, 0f), 0f)
        assertEquals(24f, MainActivity.clampFinite(999f, -24f, 24f, 0f), 0f)
        assertEquals(0.05f, MainActivity.clampFinite(-10f, 0.05f, 4f, 1f), 0f)
        assertEquals(4f, MainActivity.clampFinite(100f, 0.05f, 4f, 1f), 0f)
        assertEquals(0.75f, MainActivity.clampFinite(0.75f, 0f, 1f, 0f), 0f)

        // MIDI note & velocity integers clamp strictly to [0, 127]
        assertEquals(0, MainActivity.clampNote(Int.MIN_VALUE))
        assertEquals(0, MainActivity.clampNote(-1))
        assertEquals(60, MainActivity.clampNote(60))
        assertEquals(127, MainActivity.clampNote(127))
        assertEquals(127, MainActivity.clampNote(999))
        assertEquals(127, MainActivity.clampNote(Int.MAX_VALUE))

        assertEquals(0, MainActivity.clampVelocity(-50))
        assertEquals(100, MainActivity.clampVelocity(100))
        assertEquals(127, MainActivity.clampVelocity(255))

        // Instrument name length cap
        assertEquals("", MainActivity.sanitizeInstName(null))
        assertEquals(MainActivity.MAX_INST_NAME_LEN, MainActivity.sanitizeInstName("x".repeat(512)).length)
    }

    @Test
    fun bridgeRequestValidator_enforcesOriginTeardownAllowListAndSizeTogether() {
        assertTrue(
            MainActivity.validateBridgeRequest(
                originTrusted = true,
                bridgeActive = true,
                cmd = "sg_note_on",
                argsJson = """{"note":60,"velocity":100}"""
            )
        )
        assertFalse(
            MainActivity.validateBridgeRequest(
                originTrusted = false,
                bridgeActive = true,
                cmd = "sg_note_on",
                argsJson = """{"note":60,"velocity":100}"""
            )
        )
        assertFalse(
            MainActivity.validateBridgeRequest(
                originTrusted = true,
                bridgeActive = false,
                cmd = "sg_note_on",
                argsJson = """{"note":60,"velocity":100}"""
            )
        )
        assertFalse(
            MainActivity.validateBridgeRequest(
                originTrusted = true,
                bridgeActive = true,
                cmd = "sg_unknown_cmd",
                argsJson = "{}"
            )
        )
        assertFalse(
            MainActivity.validateBridgeRequest(
                originTrusted = true,
                bridgeActive = true,
                cmd = "sg_sync_patch",
                argsJson = "x".repeat(MainActivity.MAX_BRIDGE_ARGS_LEN + 1)
            )
        )
    }

    @Test
    fun licenseCodeNormalization_acceptsJsonAndBase64UrlOnly() {
        val json = """{"schema":"sglic-v1","licenseId":"test"}"""
        assertEquals(json, LicenseVault.normalizeLicenseJson("  $json  "))
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())
        assertEquals(json, LicenseVault.normalizeLicenseJson(encoded))
        assertEquals("", LicenseVault.normalizeLicenseJson("%%%not-a-license%%%"))
    }

    @Test
    fun patchEntitlementGate_enforcesCombiSplitAndCustomBankFeatures() {
        val freeEnt = """{"isLicensed":false,"features":[]}"""
        val stageLiteEnt = """{"isLicensed":true,"features":["Combi4Timbre","SplitZones","RigPersistence"]}"""
        val proAllEnt = """{"isLicensed":true,"features":["Combi4Timbre","SplitZones","RigPersistence","WavRecorder","MediaPlayer","CustomBankImport"]}"""

        assertTrue(MainActivity.isPatchAllowedByEntitlement(1, false, false, freeEnt))
        assertFalse(MainActivity.isPatchAllowedByEntitlement(2, false, false, freeEnt))
        assertFalse(MainActivity.isPatchAllowedByEntitlement(1, true, false, freeEnt))
        assertFalse(MainActivity.isPatchAllowedByEntitlement(1, false, true, freeEnt))

        assertTrue(MainActivity.isPatchAllowedByEntitlement(4, true, false, stageLiteEnt))
        assertFalse(MainActivity.isPatchAllowedByEntitlement(1, false, true, stageLiteEnt))

        assertTrue(MainActivity.isPatchAllowedByEntitlement(4, true, true, proAllEnt))

        assertTrue(MainActivity.isCustomOrUserInstrument("user_my_piano"))
        assertTrue(MainActivity.isCustomOrUserInstrument("USER_TEST"))
        assertTrue(MainActivity.isCustomOrUserInstrument("custom_ep"))
        assertFalse(MainActivity.isCustomOrUserInstrument("acoustic_grand_piano"))
        assertFalse(MainActivity.isCustomOrUserInstrument(null))

        assertFalse(MainActivity.isFeatureAllowedByEntitlement("CustomBankImport", freeEnt))
        assertFalse(MainActivity.isFeatureAllowedByEntitlement("CustomBankImport", stageLiteEnt))
        assertTrue(MainActivity.isFeatureAllowedByEntitlement("CustomBankImport", proAllEnt))
    }

    @Test
    fun syncFxResult_surfacesSuccessAndNativeOrPayloadRejections() {
        assertEquals(
            """{"ok":true}""",
            MainActivity.formatSyncFxResult("""{"reverb_mix":0.2}""", applied = true)
        )
        assertEquals(
            """{"ok":false,"error":"native_set_fx_rejected"}""",
            MainActivity.formatSyncFxResult("""{"reverb_mix":0.2}""", applied = false)
        )
        assertEquals(
            """{"ok":false,"error":"invalid_or_oversized_fx_payload"}""",
            MainActivity.formatSyncFxResult(null, applied = false)
        )
        assertEquals(
            """{"ok":false,"error":"invalid_or_oversized_fx_payload"}""",
            MainActivity.formatSyncFxResult("x".repeat(MainActivity.MAX_FX_JSON_LEN + 1), applied = true)
        )
        assertEquals(0, MainActivity.parseScaleIndex("chromatic"))
        assertEquals(1, MainActivity.parseScaleIndex("major"))
        assertEquals(2, MainActivity.parseScaleIndex("natural_minor"))
        assertEquals(7, MainActivity.parseScaleIndex("blues"))
        assertEquals(8, MainActivity.parseScaleIndex("harmonicMinor"))
        assertEquals(0, MainActivity.parseVelCurveIndex("linear"))
        assertEquals(1, MainActivity.parseVelCurveIndex("soft"))
        assertEquals(2, MainActivity.parseVelCurveIndex("punch"))
        assertEquals(3, MainActivity.parseVelCurveIndex("fixed100"))
        assertEquals(4, MainActivity.parseVelCurveIndex("exp"))
        assertEquals(0, MainActivity.parseArpPatternIndex("up"))
        assertEquals(1, MainActivity.parseArpPatternIndex("down"))
        assertEquals(2, MainActivity.parseArpPatternIndex("up_down"))
        assertEquals(2, MainActivity.parseArpPatternIndex("UP/DOWN"))
        assertEquals(3, MainActivity.parseArpPatternIndex("random"))
        assertEquals(0, MainActivity.parseArpDivisionIndex("1/4"))
        assertEquals(1, MainActivity.parseArpDivisionIndex("1/8"))
        assertEquals(2, MainActivity.parseArpDivisionIndex("1/16"))
        assertEquals(3, MainActivity.parseArpDivisionIndex("1/8T"))
        assertEquals(4, MainActivity.parseArpDivisionIndex("1/16T"))
        assertEquals(5, MainActivity.parseArpDivisionIndex("gospel_swing"))
        assertEquals(4, MainActivity.parseArpPatternIndex("chord_strum"))
        assertEquals(5, MainActivity.parseArpPatternIndex("gospel_roll"))
    }

    @Test
    fun monotonicSeqUpdate_acceptsIncreasingAndLegacyZero_rejectsStaleAndDuplicate() {
        val last = java.util.concurrent.atomic.AtomicLong(0L)
        assertTrue(MainActivity.isMonotonicSeqUpdate(0L, last))
        assertTrue(MainActivity.isMonotonicSeqUpdate(-1L, last))
        assertEquals(0L, last.get())

        assertTrue(MainActivity.isMonotonicSeqUpdate(5L, last))
        assertEquals(5L, last.get())
        assertFalse(MainActivity.isMonotonicSeqUpdate(5L, last))
        assertFalse(MainActivity.isMonotonicSeqUpdate(4L, last))
        assertEquals(5L, last.get())

        assertTrue(MainActivity.isMonotonicSeqUpdate(6L, last))
        assertEquals(6L, last.get())
    }

    @Test
    fun patchSplitBounds_allowsFullRangeWithVelLowOne_andFormatsStructuredResults() {
        assertFalse(MainActivity.hasLayerSplitBounds(0, 127, 1, 127))
        assertFalse(MainActivity.hasLayerSplitBounds(0, 127, 0, 127))
        assertTrue(MainActivity.hasLayerSplitBounds(0, 127, 2, 127))
        assertTrue(MainActivity.hasLayerSplitBounds(0, 127, 1, 120))
        assertTrue(MainActivity.hasLayerSplitBounds(1, 127, 1, 127))
        assertTrue(MainActivity.hasLayerSplitBounds(0, 126, 1, 127))

        assertEquals("""{"ok":true}""", MainActivity.formatSyncPatchResult(true))
        assertEquals(
            """{"ok":false,"error":"entitlement_required"}""",
            MainActivity.formatSyncPatchResult(false, "entitlement_required")
        )
        assertEquals(
            """{"ok":false,"error":"baderror"}""",
            MainActivity.formatSyncPatchResult(false, "bad\"error")
        )
    }

    @Test
    fun backgroundAudioPause_preservesActiveRecordingMediaAndFilePicker() {
        assertTrue(MainActivity.shouldPauseAudioOnBackground(false, false, false))
        assertFalse(MainActivity.shouldPauseAudioOnBackground(true, false, false))
        assertFalse(MainActivity.shouldPauseAudioOnBackground(false, true, false))
        assertFalse(MainActivity.shouldPauseAudioOnBackground(false, false, true))
    }

    @Test
    fun activeAudioRouteName_neverClaimsBuiltinSpeakerWhenExternalPresent() {
        val speakerId = 1
        val usbId = 42
        val onlySpeaker = mapOf(
            speakerId to android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
        )
        val withUsb = mapOf(
            speakerId to android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
            usbId to android.media.AudioDeviceInfo.TYPE_USB_DEVICE
        )
        assertEquals(
            "Built-in Speaker",
            MainActivity.resolveActiveAudioRouteName(speakerId, onlySpeaker)
        )
        assertEquals(
            "Built-in Speaker",
            MainActivity.resolveActiveAudioRouteName(0, onlySpeaker)
        )
        assertEquals(
            "USB DAC",
            MainActivity.resolveActiveAudioRouteName(usbId, withUsb)
        )
        assertEquals(
            null,
            MainActivity.resolveActiveAudioRouteName(0, withUsb)
        )
    }

    @Test
    fun midiStreamParser_handlesRunningStatusInterleavedClockSysexAndAftertouch() {
        val events = mutableListOf<String>()
        val parser = AndroidMidiStreamParser()
        val sink = object : AndroidMidiSink {
            override fun onNoteOn(note: Int, velocity: Int) { events.add("on:$note:$velocity") }
            override fun onNoteOff(note: Int) { events.add("off:$note") }
            override fun onPolyAftertouch(note: Int, pressure: Int) { events.add("pat:$note:$pressure") }
            override fun onControlChange(cc: Int, value: Int) { events.add("cc:$cc:$value") }
            override fun onProgramChange(program: Int) { events.add("pc:$program") }
            override fun onChannelPressure(pressure: Int) { events.add("cp:$pressure") }
            override fun onPitchBend(semitones: Float) { events.add("pb") }
            override fun onSystemRealtime(statusByte: Int) { events.add("rt:$statusByte") }
        }

        val packet = byteArrayOf(
            0x40, 0x50,                         // orphaned leading data bytes (ignored)
            0x90.toByte(), 0x3C, 0xF8.toByte(), 0x64, // NoteOn 60/100 with interleaved Clock
            0x40, 0x00,                         // Running Status NoteOn vel 0 -> NoteOff 64
            0xA0.toByte(), 0x3C, 0x55,          // Poly Aftertouch 60/85
            0xD0.toByte(), 0x42,                // Channel Pressure 66
            0xF0.toByte(), 0x7E, 0x01, 0xF7.toByte(), // SysEx skipped + clears Running Status
            0x3C, 0x64,                         // ignored after SysEx cleared Running Status
            0x90.toByte(), 0x43, 0x7F           // NoteOn 67/127
        )
        parser.feed(packet, 0, packet.size, sink)

        assertEquals(
            listOf(
                "rt:248",
                "on:60:100",
                "off:64",
                "pat:60:85",
                "cp:66",
                "on:67:127"
            ),
            events
        )
    }
}
