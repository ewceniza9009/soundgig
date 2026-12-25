#include <jni.h>
#include <oboe/Oboe.h>
#include <android/log.h>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <thread>

#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, "SOUNDGIG_OBOE", __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, "SOUNDGIG_OBOE", __VA_ARGS__)

struct SgEngine;

extern "C" {
    uint32_t soundgig_max_supported_frames();
    SgEngine* soundgig_engine_create(float sample_rate);
    void soundgig_engine_destroy(SgEngine* ptr);
    void soundgig_engine_render(SgEngine* ptr, float* out_interleaved, uint32_t frames);
    void soundgig_note_on(SgEngine* ptr, uint8_t note, uint8_t velocity);
    void soundgig_note_off(SgEngine* ptr, uint8_t note);
    void soundgig_sustain(SgEngine* ptr, bool down);
    void soundgig_sostenuto(SgEngine* ptr, bool down);
    void soundgig_soft_pedal(SgEngine* ptr, bool down);
    void soundgig_mod_wheel(SgEngine* ptr, float amount);
    void soundgig_expression(SgEngine* ptr, float amount);
    void soundgig_filter_cutoff_scale(SgEngine* ptr, float scale);
    void soundgig_pitch_bend(SgEngine* ptr, float semitones);
    void soundgig_panic(SgEngine* ptr);
    void soundgig_set_master_volume(SgEngine* ptr, float gain);
    void soundgig_set_fx(
        SgEngine* ptr, float drive_amount, float tremolo_depth, float tremolo_hz,
        float chorus_mix, float delay_mix, float delay_ms, float delay_feedback,
        float reverb_mix, float reverb_decay, float stereo_width, float master_gain
    );
    bool soundgig_set_fx_json(SgEngine* ptr, const char* fx_json);
    void soundgig_set_drone(SgEngine* ptr, bool enabled, uint8_t root_note, float volume, float brightness_hz);
    void soundgig_set_drone_profile(SgEngine* ptr, uint8_t profile);
    void soundgig_set_performance(SgEngine* ptr, uint8_t scale_idx, uint8_t scale_root, uint8_t vel_curve_idx);
    void soundgig_set_arp(
        SgEngine* ptr, bool enabled, bool latch, uint8_t pattern_idx,
        uint8_t division_idx, float bpm, uint8_t octaves, float gate
    );
    void soundgig_set_cue_routing(
        SgEngine* ptr, bool split_mono_cue, bool click_enabled, float click_bpm, float click_gain
    );
    bool soundgig_swap_patch_json(SgEngine* ptr, const char* patch_json, const char* banks_dir);
    void soundgig_register_available_banks(SgEngine* ptr, const char* csv);
    void soundgig_register_user_banks_dir(SgEngine* ptr, const char* dir);
    size_t soundgig_list_user_banks(SgEngine* ptr, uint8_t* out_buf, size_t out_cap);
    size_t soundgig_list_sf2_presets(const char* path, uint8_t* out_buf, size_t out_cap);
    size_t soundgig_import_user_sound(
        SgEngine* ptr, const char* src_path, const char* kind,
        uint16_t bank, uint16_t program, uint8_t root_note, const char* name,
        uint8_t* out_buf, size_t out_cap
    );
    bool soundgig_delete_user_bank(SgEngine* ptr, const char* id);
    size_t soundgig_resolve_patch_banks(SgEngine* ptr, const char* payload_json, uint8_t* out_buf, size_t out_cap);
    size_t soundgig_resolve_bank_for_inst(SgEngine* ptr, const char* inst, uint8_t* out_buf, size_t out_cap);
    bool soundgig_sync_studio_patch(SgEngine* ptr, const char* payload_json, const char* banks_dir);
    bool soundgig_play_bank_note(SgEngine* ptr, const char* inst, uint8_t note, uint8_t vel, float gain, const char* banks_dir);
    void soundgig_stop_bank_note(SgEngine* ptr, uint8_t note);
    void soundgig_stop_one_shots(SgEngine* ptr);
    void soundgig_trim_cache(SgEngine* ptr, size_t target_bytes);
    void soundgig_get_telemetry(SgEngine* ptr, uint32_t* out_voices, float* out_peak_l, float* out_peak_r);
    void soundgig_get_telemetry_ex(
        SgEngine* ptr, uint32_t* out_voices, float* out_peak_l, float* out_peak_r,
        float* out_ram_mb, uint32_t* out_loaded_banks, uint64_t* out_held_lo, uint64_t* out_held_hi
    );
    void soundgig_looper_rec_play(SgEngine* ptr);
    void soundgig_looper_stop(SgEngine* ptr);
    void soundgig_looper_clear(SgEngine* ptr);
    void soundgig_looper_volume(SgEngine* ptr, float volume);
    uint8_t soundgig_looper_state(SgEngine* ptr);
    bool soundgig_recorder_start(SgEngine* ptr, const char* path);
    bool soundgig_recorder_stop(SgEngine* ptr);
    size_t soundgig_android_machine_code(const char* android_id, uint8_t* out_buf, size_t out_cap);
    size_t soundgig_license_entitlement_json(
        const char* vault_json, const char* machine_code, int64_t now, uint8_t* out_buf, size_t out_cap
    );
}

class SoundGigOboe : public oboe::AudioStreamDataCallback, public oboe::AudioStreamErrorCallback {
public:
    bool start() {
        std::lock_guard<std::mutex> lock(mMutex);
        mShuttingDown.store(false, std::memory_order_release);
        return startLocked(/*preserveEngine=*/true);
    }

private:
    void closeStreamLocked() {
        if (mStream) {
            mStream->stop();
            mStream->close();
            mStream.reset();
        }
    }

    bool startLocked(bool preserveEngine) {
        // Stop & close any prior stream FIRST so no onAudioReady callback is in flight.
        closeStreamLocked();

        oboe::AudioStreamBuilder builder;
        builder.setDirection(oboe::Direction::Output)
               ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
               ->setSharingMode(oboe::SharingMode::Exclusive)
               ->setUsage(oboe::Usage::Game)
               ->setContentType(oboe::ContentType::Music)
               ->setFormat(oboe::AudioFormat::Float)
               ->setChannelCount(2)
               ->setDataCallback(this)
               ->setErrorCallback(this);

        oboe::Result r = builder.openStream(mStream);
        if (r != oboe::Result::OK || !mStream) {
            LOGE("Failed to open Oboe stream: %s", oboe::convertToText(r));
            return false;
        }

        mMaxSupportedFrames = soundgig_max_supported_frames();
        if (mMaxSupportedFrames == 0) {
            mMaxSupportedFrames = 16384;
        }

        int32_t burst = mStream->getFramesPerBurst();
        if (burst > 0) {
            // 3x burst on ultra-small <=128-frame bursts (e.g. 96->288 = 6ms) eliminates
            // MIUI power-governor audio hiccups on 4-layer Combis while staying ultra-low latency.
            int32_t targetBuf = (burst <= 128) ? (burst * 3) : (burst * 2);
            int32_t maxAllowed = static_cast<int32_t>(mMaxSupportedFrames);
            if (targetBuf > maxAllowed) {
                targetBuf = maxAllowed;
            }
            mStream->setBufferSizeInFrames(targetBuf);
        }

        int32_t newSampleRate = mStream->getSampleRate();
        mBufferFrames = mStream->getBufferSizeInFrames();
        mIsAAudio = (mStream->getAudioApi() == oboe::AudioApi::AAudio);

        {
            // Hold unique_lock while stream is stopped/closed so JNI setters cannot interleave.
            std::unique_lock<std::shared_mutex> elock(mEngineLock);
            bool canReuse = preserveEngine && mEngine != nullptr && newSampleRate == mSampleRate;
            if (!canReuse) {
                if (mEngine) {
                    soundgig_engine_destroy(mEngine);
                    mEngine = nullptr;
                }
                mSampleRate = newSampleRate;
                mEngine = soundgig_engine_create(static_cast<float>(mSampleRate));
                if (mEngine) {
                    if (!mAvailableBanksCsv.empty()) {
                        soundgig_register_available_banks(mEngine, mAvailableBanksCsv.c_str());
                    }
                    if (!mLastPatchJson.empty() && !mLastBanksDir.empty()) {
                        soundgig_sync_studio_patch(mEngine, mLastPatchJson.c_str(), mLastBanksDir.c_str());
                    }
                    if (!mLastFxJson.empty()) {
                        soundgig_set_fx_json(mEngine, mLastFxJson.c_str());
                    }
                    soundgig_set_master_volume(mEngine, mLastMasterGain);
                }
            }
        }

        r = mStream->requestStart();
        if (r != oboe::Result::OK) {
            LOGE("Failed to start Oboe stream: %s", oboe::convertToText(r));
            closeStreamLocked();
            return false;
        }

        mRetryAttempts.store(0, std::memory_order_relaxed);
        LOGI("Oboe started: %d Hz, burst=%d, buf=%d, api=%s",
             mSampleRate, burst, mBufferFrames, mIsAAudio ? "AAudio" : "OpenSLES");
        return true;
    }

    void scheduleOffCallbackRestart() {
        if (mShuttingDown.load(std::memory_order_acquire)) {
            return;
        }
        if (mRestartScheduled.exchange(true, std::memory_order_acq_rel)) {
            return;
        }
        std::thread([this]() {
            static constexpr int kBackoffMs[] = {100, 250, 500, 1000, 2000};
            static constexpr int kMaxAttempts = 5;
            for (int i = 0; i < kMaxAttempts; ++i) {
                if (mShuttingDown.load(std::memory_order_acquire)) {
                    break;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(kBackoffMs[i]));
                if (mShuttingDown.load(std::memory_order_acquire)) {
                    break;
                }
                int attempt = mRetryAttempts.fetch_add(1, std::memory_order_relaxed) + 1;
                LOGI("Oboe off-callback restart attempt %d/%d", attempt, kMaxAttempts);
                std::lock_guard<std::mutex> lock(mMutex);
                if (mShuttingDown.load(std::memory_order_acquire)) {
                    break;
                }
                if (startLocked(/*preserveEngine=*/true)) {
                    break;
                }
            }
            mRestartScheduled.store(false, std::memory_order_release);
        }).detach();
    }

public:

    void stop() {
        mShuttingDown.store(true, std::memory_order_release);
        std::lock_guard<std::mutex> lock(mMutex);
        stopLocked();
    }

    void pause() {
        std::lock_guard<std::mutex> lock(mMutex);
        if (mStream && mStream->getState() == oboe::StreamState::Started) {
            mStream->requestPause();
        }
    }

    void resume() {
        std::lock_guard<std::mutex> lock(mMutex);
        if (mShuttingDown.load(std::memory_order_acquire)) {
            return;
        }
        if (mStream) {
            auto st = mStream->getState();
            if (st == oboe::StreamState::Paused || st == oboe::StreamState::Pausing ||
                st == oboe::StreamState::Open || st == oboe::StreamState::Stopped) {
                if (mStream->requestStart() != oboe::Result::OK) {
                    // Stream was invalidated while backgrounded; recreate cleanly preserving state
                    startLocked(/*preserveEngine=*/true);
                }
            }
        } else {
            startLocked(/*preserveEngine=*/true);
        }
    }

    oboe::DataCallbackResult onAudioReady(
            oboe::AudioStream* /*stream*/,
            void* audioData,
            int32_t numFrames) override {
        if (!audioData || numFrames <= 0) {
            return oboe::DataCallbackResult::Continue;
        }
        uint32_t reqFrames = static_cast<uint32_t>(numFrames);
        if (reqFrames > mMaxSupportedFrames) {
            // Reject frame counts exceeding the shared MAX_SUPPORTED_FRAMES contract before
            // invoking FFI, avoiding partial zero-fills or stale tails.
            return oboe::DataCallbackResult::Continue;
        }
        // Non-blocking try_to_lock: never stalls the real-time audio thread, yet guarantees
        // mEngine cannot be destroyed concurrently while render is executing.
        std::shared_lock<std::shared_mutex> lk(mEngineLock, std::try_to_lock);
        if (lk.owns_lock() && mEngine) {
            auto t0 = std::chrono::steady_clock::now();
            soundgig_engine_render(mEngine, static_cast<float*>(audioData), reqFrames);
            auto us = std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - t0
            ).count();
            mRenderUs.store(static_cast<uint32_t>(us), std::memory_order_relaxed);
        } else {
            std::memset(audioData, 0, static_cast<size_t>(reqFrames) * 2 * sizeof(float));
        }
        return oboe::DataCallbackResult::Continue;
    }

    void onErrorAfterClose(oboe::AudioStream* /*stream*/, oboe::Result error) override {
        LOGE("Oboe stream error after close: %s — scheduling off-callback restart", oboe::convertToText(error));
        scheduleOffCallbackRestart();
    }

    float latencyMs() const {
        if (!mStream) return 0.0f;
        auto res = mStream->calculateLatencyMillis();
        if (res) return static_cast<float>(res.value());
        int32_t sr = mStream->getSampleRate();
        int32_t buf = mStream->getBufferSizeInFrames();
        return sr > 0 ? (static_cast<float>(buf) / static_cast<float>(sr)) * 1000.0f : 0.0f;
    }

    int32_t sampleRate() const { return mSampleRate; }
    int32_t bufferFrames() const { return mBufferFrames; }
    bool isAAudio() const { return mIsAAudio; }
    uint32_t renderUs() const { return mRenderUs.load(std::memory_order_relaxed); }
    SgEngine* engine() const { return mEngine; }
    std::shared_mutex& engineLock() { return mEngineLock; }
    void setAvailableBanksCsv(const char* csv) {
        std::unique_lock<std::shared_mutex> elock(mEngineLock);
        mAvailableBanksCsv = csv ? csv : "";
        if (mEngine && !mAvailableBanksCsv.empty()) {
            soundgig_register_available_banks(mEngine, mAvailableBanksCsv.c_str());
        }
    }

    bool syncStudioPatchAndCache(const char* payloadJson, const char* banksDir) {
        std::unique_lock<std::shared_mutex> elock(mEngineLock);
        if (payloadJson) mLastPatchJson = payloadJson;
        if (banksDir) mLastBanksDir = banksDir;
        if (!mEngine) return false;
        return soundgig_sync_studio_patch(mEngine, payloadJson, banksDir);
    }

    bool setFxJsonAndCache(const char* fxJson) {
        std::unique_lock<std::shared_mutex> elock(mEngineLock);
        if (fxJson) mLastFxJson = fxJson;
        if (!mEngine) return false;
        return soundgig_set_fx_json(mEngine, fxJson);
    }

    void setMasterVolumeAndCache(float gain) {
        std::unique_lock<std::shared_mutex> elock(mEngineLock);
        mLastMasterGain = gain;
        if (mEngine) {
            soundgig_set_master_volume(mEngine, gain);
        }
    }

private:
    void stopLocked() {
        closeStreamLocked();
        std::unique_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_engine_destroy(mEngine);
            mEngine = nullptr;
        }
    }

    std::mutex mMutex;
    std::shared_mutex mEngineLock;
    std::shared_ptr<oboe::AudioStream> mStream;
    SgEngine* mEngine = nullptr;
    std::string mAvailableBanksCsv;
    std::string mLastPatchJson;
    std::string mLastBanksDir;
    std::string mLastFxJson;
    float mLastMasterGain = 2.85056f;
    int32_t mSampleRate = 48000;
    int32_t mBufferFrames = 192;
    uint32_t mMaxSupportedFrames = 16384;
    bool mIsAAudio = true;
    std::atomic<uint32_t> mRenderUs{0};
    std::atomic<bool> mShuttingDown{false};
    std::atomic<bool> mRestartScheduled{false};
    std::atomic<int> mRetryAttempts{0};
};

static SoundGigOboe gOboe;

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_start(JNIEnv*, jobject) {
    return gOboe.start() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_stop(JNIEnv*, jobject) {
    gOboe.stop();
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_pause(JNIEnv*, jobject) {
    gOboe.pause();
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_resume(JNIEnv*, jobject) {
    gOboe.resume();
}

JNIEXPORT jfloat JNICALL
Java_com_soundgig_app_NativeAudio_getLatencyMs(JNIEnv*, jobject) {
    return gOboe.latencyMs();
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_getSampleRate(JNIEnv*, jobject) {
    return static_cast<jint>(gOboe.sampleRate());
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_getBufferFrames(JNIEnv*, jobject) {
    return static_cast<jint>(gOboe.bufferFrames());
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_getRenderUs(JNIEnv*, jobject) {
    return static_cast<jint>(gOboe.renderUs());
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_isAAudio(JNIEnv*, jobject) {
    return gOboe.isAAudio() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_noteOn(JNIEnv*, jobject, jint note, jint vel) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_note_on(eng, static_cast<uint8_t>(note), static_cast<uint8_t>(vel));
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_noteOff(JNIEnv*, jobject, jint note) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_note_off(eng, static_cast<uint8_t>(note));
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_sustain(JNIEnv*, jobject, jboolean down) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_sustain(eng, down == JNI_TRUE);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_sostenuto(JNIEnv*, jobject, jboolean down) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_sostenuto(eng, down == JNI_TRUE);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_softPedal(JNIEnv*, jobject, jboolean down) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_soft_pedal(eng, down == JNI_TRUE);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_modWheel(JNIEnv*, jobject, jfloat amount) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_mod_wheel(eng, amount);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_expression(JNIEnv*, jobject, jfloat amount) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_expression(eng, amount);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_filterCutoffScale(JNIEnv*, jobject, jfloat scale) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_filter_cutoff_scale(eng, scale);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_pitchBend(JNIEnv*, jobject, jfloat semitones) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_pitch_bend(eng, semitones);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_panic(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_panic(eng);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setMasterVolume(JNIEnv*, jobject, jfloat gain) {
    gOboe.setMasterVolumeAndCache(gain);
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setFx(
    JNIEnv*, jobject,
    jfloat drive, jfloat tremDepth, jfloat tremHz, jfloat chorus,
    jfloat delayMix, jfloat delayMs, jfloat delayFb,
    jfloat reverbMix, jfloat reverbDecay, jfloat width, jfloat master
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_set_fx(
            eng, drive, tremDepth, tremHz, chorus,
            delayMix, delayMs, delayFb, reverbMix, reverbDecay, width, master
        );
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setDrone(
    JNIEnv*, jobject, jboolean enabled, jint root, jfloat vol, jfloat brightness
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_set_drone(eng, enabled == JNI_TRUE, static_cast<uint8_t>(root), vol, brightness);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setDroneProfile(
    JNIEnv*, jobject, jint profile
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_set_drone_profile(eng, static_cast<uint8_t>(profile < 0 ? 0 : (profile > 11 ? 11 : profile)));
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setPerformance(
    JNIEnv*, jobject, jint scaleIdx, jint scaleRoot, jint velCurveIdx
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_set_performance(
            eng,
            static_cast<uint8_t>(scaleIdx),
            static_cast<uint8_t>(scaleRoot),
            static_cast<uint8_t>(velCurveIdx)
        );
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setArp(
    JNIEnv*, jobject, jboolean enabled, jboolean latch, jint patIdx,
    jint divIdx, jfloat bpm, jint octaves, jfloat gate
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_set_arp(
            eng, enabled == JNI_TRUE, latch == JNI_TRUE,
            static_cast<uint8_t>(patIdx), static_cast<uint8_t>(divIdx),
            bpm, static_cast<uint8_t>(octaves), gate
        );
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setCueRouting(
    JNIEnv*, jobject, jboolean splitMonoCue, jboolean clickEnabled, jfloat clickBpm, jfloat clickGain
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_set_cue_routing(
            eng, splitMonoCue == JNI_TRUE, clickEnabled == JNI_TRUE, clickBpm, clickGain
        );
    }
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_swapPatchJson(
    JNIEnv* env, jobject, jstring patchJson, jstring banksDir
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    const char* json = env->GetStringUTFChars(patchJson, nullptr);
    const char* dir = env->GetStringUTFChars(banksDir, nullptr);
    bool ok = soundgig_swap_patch_json(eng, json, dir);
    env->ReleaseStringUTFChars(patchJson, json);
    env->ReleaseStringUTFChars(banksDir, dir);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_registerAvailableBanks(JNIEnv* env, jobject, jstring csv) {
    const char* s = env->GetStringUTFChars(csv, nullptr);
    gOboe.setAvailableBanksCsv(s);
    env->ReleaseStringUTFChars(csv, s);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_resolveBanksForPatch(JNIEnv* env, jobject, jstring payloadJson) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return env->NewStringUTF("");
    const char* json = env->GetStringUTFChars(payloadJson, nullptr);
    char buf[1024];
    buf[0] = '\0';
    soundgig_resolve_patch_banks(eng, json, reinterpret_cast<uint8_t*>(buf), sizeof(buf));
    env->ReleaseStringUTFChars(payloadJson, json);
    return env->NewStringUTF(buf);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_resolveBankForInst(JNIEnv* env, jobject, jstring inst) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return env->NewStringUTF("");
    const char* s = env->GetStringUTFChars(inst, nullptr);
    char buf[256];
    buf[0] = '\0';
    soundgig_resolve_bank_for_inst(eng, s, reinterpret_cast<uint8_t*>(buf), sizeof(buf));
    env->ReleaseStringUTFChars(inst, s);
    return env->NewStringUTF(buf);
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_syncStudioPatch(
    JNIEnv* env, jobject, jstring payloadJson, jstring banksDir
) {
    const char* json = env->GetStringUTFChars(payloadJson, nullptr);
    const char* dir = env->GetStringUTFChars(banksDir, nullptr);
    bool ok = gOboe.syncStudioPatchAndCache(json, dir);
    env->ReleaseStringUTFChars(payloadJson, json);
    env->ReleaseStringUTFChars(banksDir, dir);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_playBankNote(
    JNIEnv* env, jobject, jstring inst, jint note, jint vel, jfloat gain, jstring banksDir
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    const char* instStr = env->GetStringUTFChars(inst, nullptr);
    const char* dir = env->GetStringUTFChars(banksDir, nullptr);
    bool ok = soundgig_play_bank_note(
        eng, instStr,
        static_cast<uint8_t>(note), static_cast<uint8_t>(vel), gain, dir
    );
    env->ReleaseStringUTFChars(inst, instStr);
    env->ReleaseStringUTFChars(banksDir, dir);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_trimCache(JNIEnv*, jobject, jint targetMb) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        size_t bytes = (targetMb > 0) ? (static_cast<size_t>(targetMb) * 1024ULL * 1024ULL) : 0ULL;
        soundgig_trim_cache(eng, bytes);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_stopBankNote(JNIEnv*, jobject, jint note) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_stop_bank_note(eng, static_cast<uint8_t>(note));
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_stopOneShots(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_stop_one_shots(eng);
    }
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_setFxJson(JNIEnv* env, jobject, jstring fxJson) {
    const char* json = env->GetStringUTFChars(fxJson, nullptr);
    bool ok = gOboe.setFxJsonAndCache(json);
    env->ReleaseStringUTFChars(fxJson, json);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_looperRecPlay(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_looper_rec_play(eng);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_looperStop(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_looper_stop(eng);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_looperClear(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_looper_clear(eng);
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_looperVolume(JNIEnv*, jobject, jfloat volume) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_looper_volume(eng, volume);
    }
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_looperState(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    return eng ? static_cast<jint>(soundgig_looper_state(eng)) : 0;
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_recorderStart(JNIEnv* env, jobject, jstring path) {
    if (!path) return JNI_FALSE;
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    const char* cpath = env->GetStringUTFChars(path, nullptr);
    bool ok = cpath ? soundgig_recorder_start(eng, cpath) : false;
    if (cpath) env->ReleaseStringUTFChars(path, cpath);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_recorderStop(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    return (eng && soundgig_recorder_stop(eng)) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_getActiveVoices(JNIEnv*, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    uint32_t v = 0;
    float l = 0, r = 0;
    if (auto* eng = gOboe.engine()) {
        soundgig_get_telemetry(eng, &v, &l, &r);
    }
    return static_cast<jint>(v);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_getTelemetryJson(JNIEnv* env, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    uint32_t voices = 0;
    float pl = 0.0f, pr = 0.0f, ramMb = 0.0f;
    uint32_t loadedBanks = 0;
    uint64_t heldLo = 0, heldHi = 0;
    if (auto* eng = gOboe.engine()) {
        soundgig_get_telemetry_ex(
            eng, &voices, &pl, &pr, &ramMb, &loadedBanks, &heldLo, &heldHi
        );
    }
    uint32_t lo0 = static_cast<uint32_t>(heldLo & 0xFFFFFFFFULL);
    uint32_t lo1 = static_cast<uint32_t>(heldLo >> 32);
    uint32_t hi0 = static_cast<uint32_t>(heldHi & 0xFFFFFFFFULL);
    uint32_t hi1 = static_cast<uint32_t>(heldHi >> 32);
    char buf[512];
    std::snprintf(
        buf, sizeof(buf),
        "{\"activeVoices\":%u,\"peakL\":%.4f,\"peakR\":%.4f,\"renderUs\":%u,"
        "\"latencyMs\":%.2f,\"sampleRate\":%d,\"bufferFrames\":%d,"
        "\"ramMb\":%.1f,\"ramBudgetMb\":512.0,\"audioDevice\":\"%s\","
        "\"heldNotesLo\":%u,\"heldNotesHi\":%u,\"heldNotes2\":%u,\"heldNotes3\":%u,"
        "\"loadedBanks\":%u,\"totalBanks\":342}",
        voices, pl, pr, gOboe.renderUs(),
        gOboe.latencyMs(), gOboe.sampleRate(), gOboe.bufferFrames(),
        ramMb, gOboe.isAAudio() ? "Android Oboe AAudio (Low-Latency)" : "Android OpenSL ES",
        lo0, lo1, hi0, hi1, loadedBanks
    );
    return env->NewStringUTF(buf);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_androidMachineCode(JNIEnv* env, jobject, jstring androidId) {
    char buf[128];
    buf[0] = '\0';
    if (androidId != nullptr) {
        const char* id = env->GetStringUTFChars(androidId, nullptr);
        soundgig_android_machine_code(id, reinterpret_cast<uint8_t*>(buf), sizeof(buf));
        env->ReleaseStringUTFChars(androidId, id);
    }
    return env->NewStringUTF(buf);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_licenseEntitlementJson(
    JNIEnv* env, jobject, jstring vaultJson, jstring machineCode, jlong now
) {
    char buf[16384 + 1];
    buf[0] = '\0';
    if (vaultJson == nullptr || machineCode == nullptr) {
        return env->NewStringUTF(buf);
    }
    const char* vault = env->GetStringUTFChars(vaultJson, nullptr);
    const char* code = env->GetStringUTFChars(machineCode, nullptr);
    soundgig_license_entitlement_json(
        vault, code, static_cast<int64_t>(now), reinterpret_cast<uint8_t*>(buf), sizeof(buf)
    );
    env->ReleaseStringUTFChars(vaultJson, vault);
    env->ReleaseStringUTFChars(machineCode, code);
    return env->NewStringUTF(buf);
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_registerUserBanksDir(JNIEnv* env, jobject, jstring dirPath) {
    if (dirPath == nullptr) return;
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        const char* p = env->GetStringUTFChars(dirPath, nullptr);
        soundgig_register_user_banks_dir(eng, p);
        env->ReleaseStringUTFChars(dirPath, p);
    }
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_listUserBanksJson(JNIEnv* env, jobject) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    std::string out(65536, '\0');
    if (auto* eng = gOboe.engine()) {
        size_t n = soundgig_list_user_banks(eng, reinterpret_cast<uint8_t*>(out.data()), out.size());
        out.resize(n);
    } else {
        out = "[]";
    }
    return env->NewStringUTF(out.c_str());
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_listSf2PresetsJson(JNIEnv* env, jobject, jstring path) {
    if (path == nullptr) return env->NewStringUTF("[]");
    std::string out(131072, '\0');
    const char* p = env->GetStringUTFChars(path, nullptr);
    size_t n = soundgig_list_sf2_presets(p, reinterpret_cast<uint8_t*>(out.data()), out.size());
    env->ReleaseStringUTFChars(path, p);
    out.resize(n);
    return env->NewStringUTF(n > 0 ? out.c_str() : "[]");
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_importUserSoundJson(
    JNIEnv* env, jobject, jstring srcPath, jstring kind,
    jint bank, jint program, jint rootNote, jstring name
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng || srcPath == nullptr || kind == nullptr) {
        return env->NewStringUTF("{\"ok\":false,\"error\":\"engine_not_ready\"}");
    }
    const char* sp = env->GetStringUTFChars(srcPath, nullptr);
    const char* kp = env->GetStringUTFChars(kind, nullptr);
    const char* np = name != nullptr ? env->GetStringUTFChars(name, nullptr) : "";
    char buf[2048];
    buf[0] = '\0';
    size_t n = soundgig_import_user_sound(
        eng, sp, kp,
        static_cast<uint16_t>(bank < 0 ? 0 : (bank > 65535 ? 65535 : bank)),
        static_cast<uint16_t>(program < 0 ? 0 : (program > 65535 ? 65535 : program)),
        static_cast<uint8_t>(rootNote < 0 ? 0 : (rootNote > 127 ? 127 : rootNote)),
        np, reinterpret_cast<uint8_t*>(buf), sizeof(buf)
    );
    env->ReleaseStringUTFChars(srcPath, sp);
    env->ReleaseStringUTFChars(kind, kp);
    if (name != nullptr) env->ReleaseStringUTFChars(name, np);
    return env->NewStringUTF(n > 0 ? buf : "{\"ok\":false,\"error\":\"import_failed\"}");
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_deleteUserBank(JNIEnv* env, jobject, jstring id) {
    if (id == nullptr) return JNI_FALSE;
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    const char* idp = env->GetStringUTFChars(id, nullptr);
    bool ok = soundgig_delete_user_bank(eng, idp);
    env->ReleaseStringUTFChars(id, idp);
    return ok ? JNI_TRUE : JNI_FALSE;
}

} // extern "C"
