package com.soundgig.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.webkit.WebSettings
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicReference

/**
 * Android instrumented security & Oboe lifecycle tests (S-3 & T-3).
 *
 * Executed on release tags and nightly API 35 emulator / device runs (never on PR CI).
 */
@RunWith(AndroidJUnit4::class)
class BridgeAndOboeInstrumentedTest {

    @Test
    fun webViewHardening_locksAssetHostAndDisablesFileAccess() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val webView = activity.webViewForTest()
                assertNotNull("MainActivity must initialize its WebView", webView)
                val settings = webView!!.settings
                assertFalse("allowFileAccess must be disabled", settings.allowFileAccess)
                assertEquals(
                    "Mixed content must be strictly disallowed",
                    WebSettings.MIXED_CONTENT_NEVER_ALLOW,
                    settings.mixedContentMode
                )
                assertEquals(
                    "Asset host must be locked to appassets.androidplatform.net",
                    "appassets.androidplatform.net",
                    MainActivity.TRUSTED_ASSET_HOST
                )
                assertTrue(
                    MainActivity.isTrustedStudioOrigin(
                        "https://appassets.androidplatform.net/assets/studio/index.html"
                    )
                )
                assertFalse(MainActivity.isTrustedStudioOrigin("file:///android_asset/studio/index.html"))
                assertFalse(MainActivity.isTrustedStudioOrigin("https://evil.example/assets/studio/index.html"))
            }
        }
    }

    @Test
    fun bridgeNegativeCases_rejectUntrustedOriginUnknownCommandsOversizedArgsAndNonFiniteFloats() {
        val capturedActivity = AtomicReference<MainActivity?>(null)

        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                capturedActivity.set(activity)

                // 1. Untrusted origin must reject both invoke() and direct JNI fast paths
                activity.setTrustedOriginForTest(false)
                assertEquals("null", activity.invokeBridgeForTest("sg_telemetry", null))
                assertEquals("null", activity.invokeBridgeForTest("sg_list_devices", null))
                activity.callDirectBridgeNoteOnForTest(60, 120)
                activity.callDirectBridgePitchBendForTest(Float.NaN)

                // 2. Trusted origin: unknown commands and oversized payloads must be rejected
                activity.setTrustedOriginForTest(true)
                assertEquals("null", activity.invokeBridgeForTest("sg_nonexistent_command", "{}"))
                assertEquals("null", activity.invokeBridgeForTest("", null))

                val oversized = "x".repeat(MainActivity.MAX_BRIDGE_ARGS_LEN + 64)
                assertEquals("null", activity.invokeBridgeForTest("sg_sync_patch", oversized))

                // 3. NaN / Inf / extreme floats & malformed JSON must clamp safely without crashing
                assertEquals(
                    "null",
                    activity.invokeBridgeForTest("sg_pitch_bend", """{"semitones":"NaN"}""")
                )
                assertEquals(
                    "null",
                    activity.invokeBridgeForTest("sg_mod_wheel", """{"amount":999999.0}""")
                )
                assertEquals(
                    "null",
                    activity.invokeBridgeForTest("sg_filter_cutoff", """{"scale":-1000.0}""")
                )
                assertEquals(
                    "null",
                    activity.invokeBridgeForTest("sg_set_master_volume", """{"gain":1e30}""")
                )
                assertEquals(
                    "null",
                    activity.invokeBridgeForTest("sg_sync_fx", "{not-valid-json")
                )
                activity.callDirectBridgePitchBendForTest(Float.NaN)
                activity.callDirectBridgePitchBendForTest(Float.POSITIVE_INFINITY)
                activity.callDirectBridgePitchBendForTest(Float.NEGATIVE_INFINITY)
                activity.callDirectBridgeNoteOnForTest(-10, 999)

                // 4. Valid telemetry call succeeds with parseable JSON
                val telemetry = activity.invokeBridgeForTest("sg_telemetry", null)
                assertTrue("Expected JSON object from sg_telemetry", telemetry.startsWith("{"))
                val parsed = JSONObject(telemetry)
                assertTrue(parsed.has("loading"))
            }
        }

        // 5. Post-teardown bridge calls after ActivityScenario.close() / onDestroy() must be safe no-ops
        val destroyedActivity = capturedActivity.get()
        assertNotNull(destroyedActivity)
        assertEquals("null", destroyedActivity!!.invokeBridgeForTest("sg_telemetry", null))
        assertEquals("null", destroyedActivity.invokeBridgeForTest("sg_sync_patch", """{"payload":{"name":"PostDestroy","layers":[]}}"""))
        destroyedActivity.callDirectBridgeNoteOnForTest(60, 100)
        destroyedActivity.callDirectBridgePitchBendForTest(2.0f)
    }

    @Test
    fun oboeLifecycle_rotationAndAudioFocusSmoke() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            // Initial Oboe smoke check
            scenario.onActivity { activity ->
                assertTrue("NativeAudio sample rate must be sane", NativeAudio.getSampleRate() >= 0)
                NativeAudio.noteOn(60, 100)
                NativeAudio.noteOff(60)
                NativeAudio.panic()

                // Simulate transient audio focus loss and regain (pause / resume)
                val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    .setOnAudioFocusChangeListener { change ->
                        if (change <= 0) {
                            NativeAudio.panic()
                            NativeAudio.pause()
                        } else {
                            NativeAudio.resume()
                        }
                    }
                    .build()
                audioManager.requestAudioFocus(focusRequest)
                NativeAudio.pause()
                NativeAudio.resume()
                audioManager.abandonAudioFocusRequest(focusRequest)

                val devicesJson = activity.invokeBridgeForTest("sg_list_devices", null)
                val devices = JSONObject(devicesJson)
                assertTrue("sg_list_devices must include audioDevices", devices.has("audioDevices"))
            }

            // Simulate configuration change / rotation via Activity recreation
            scenario.recreate()
            scenario.onActivity { recreated ->
                assertNotNull("Recreated activity must hold a WebView", recreated.webViewForTest())
                val telemetry = JSONObject(recreated.invokeBridgeForTest("sg_telemetry", null))
                assertTrue(telemetry.has("midiConnected"))
                NativeAudio.panic()
            }
        }
    }
}
