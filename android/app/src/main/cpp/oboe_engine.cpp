#include <jni.h>
#include <oboe/Oboe.h>
#include <android/log.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <thread>
#include <vector>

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
    void soundgig_filter_cutoff_scale(SgEngine* ptr, float scale, float resonance);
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
    void soundgig_set_speaker_relief(SgEngine* ptr, bool enabled);
    void soundgig_set_performance(SgEngine* ptr, uint8_t scale_idx, uint8_t scale_root, uint8_t vel_curve_idx);
    void soundgig_set_arp(
        SgEngine* ptr, bool enabled, bool latch, uint8_t pattern_idx,
        uint8_t division_idx, float bpm, uint8_t octaves, float gate, float swing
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

static inline uint8_t clampU8(jint v, uint8_t lo, uint8_t hi) {
    if (v < static_cast<jint>(lo)) return lo;
    if (v > static_cast<jint>(hi)) return hi;
    return static_cast<uint8_t>(v);
}

static inline jstring safeNewStringUtf(JNIEnv* env, const char* s) {
    if (!env) return nullptr;
    return env->NewStringUTF(s ? s : "");
}

class JniUtfChars {
public:
    JniUtfChars(JNIEnv* env, jstring str) : mEnv(env), mStr(str) {
        if (mEnv && mStr && !mEnv->ExceptionCheck()) {
            mChars = mEnv->GetStringUTFChars(mStr, nullptr);
            if (mEnv->ExceptionCheck()) {
                mEnv->ExceptionClear();
                mChars = nullptr;
            }
        }
    }
    ~JniUtfChars() {
        if (mEnv && mStr && mChars) {
            mEnv->ReleaseStringUTFChars(mStr, mChars);
        }
    }
    JniUtfChars(const JniUtfChars&) = delete;
    JniUtfChars& operator=(const JniUtfChars&) = delete;
    const char* get() const { return mChars; }
    explicit operator bool() const { return mChars != nullptr; }

private:
    JNIEnv* mEnv = nullptr;
    jstring mStr = nullptr;
    const char* mChars = nullptr;
};

class SoundGigOboe : public oboe::AudioStreamDataCallback, public oboe::AudioStreamErrorCallback {
public:
    enum StreamFormat : int32_t {
        kFmtFloat = 0,
        kFmtI16   = 1,
        kFmtI24   = 2,
        kFmtI32   = 3,
    };

    bool start() {
        std::lock_guard<std::mutex> lock(mMutex);
        mShuttingDown.store(false, std::memory_order_release);
        return startLocked(/*preserveEngine=*/true);
    }

    void setRouteConfig(int32_t deviceId, int32_t sampleRate, int32_t burstMode) {
        std::lock_guard<std::mutex> lock(mMutex);
        mPreferredDeviceId = deviceId > 0 ? deviceId : oboe::kUnspecified;
        mPreferredSampleRate = (sampleRate >= 8000 && sampleRate <= 192000) ? sampleRate : oboe::kUnspecified;
        mBurstMode = (burstMode >= 0 && burstMode <= 3) ? burstMode : 0;
    }

    bool configureAndRestart(int32_t deviceId, int32_t sampleRate, int32_t burstMode) {
        std::lock_guard<std::mutex> lock(mMutex);
        mPreferredDeviceId = deviceId > 0 ? deviceId : oboe::kUnspecified;
        mPreferredSampleRate = (sampleRate >= 8000 && sampleRate <= 192000) ? sampleRate : oboe::kUnspecified;
        mBurstMode = (burstMode >= 0 && burstMode <= 3) ? burstMode : 0;
        if (mShuttingDown.load(std::memory_order_acquire)) {
            return false;
        }
        return startLocked(/*preserveEngine=*/true);
    }

private:
    static inline float clampUnitFinite(float s) {
        if (!std::isfinite(s)) return 0.0f;
        return std::clamp(s, -1.0f, 1.0f);
    }

    static inline int32_t toStreamFormat(oboe::AudioFormat fmt) {
        switch (fmt) {
            case oboe::AudioFormat::Float: return kFmtFloat;
            case oboe::AudioFormat::I16:   return kFmtI16;
            case oboe::AudioFormat::I24:   return kFmtI24;
            case oboe::AudioFormat::I32:   return kFmtI32;
            default:                       return -1;
        }
    }

    static inline size_t bytesPerSampleForFormat(int32_t fmt) {
        switch (fmt) {
            case kFmtI16: return sizeof(int16_t);
            case kFmtI24: return 3u;
            case kFmtI32: return sizeof(int32_t);
            default:      return sizeof(float);
        }
    }

    static inline const char* formatNameFor(int32_t fmt) {
        switch (fmt) {
            case kFmtI16: return "I16";
            case kFmtI24: return "I24";
            case kFmtI32: return "I32";
            default:      return "Float";
        }
    }

    void closeStreamLocked() {
        if (mStream) {
            mStream->stop();
            mStream->close();
        }
        mUseLatencyTuner.store(false, std::memory_order_release);
        mLatencyTuner.reset();
        mStream.reset();
    }

    bool startLocked(bool preserveEngine) {
        // Stop & close any prior stream FIRST so no onAudioReady callback is in flight.
        closeStreamLocked();

        auto configureBase = [this](oboe::AudioStreamBuilder& b) {
            b.setDirection(oboe::Direction::Output)
             ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
             ->setUsage(oboe::Usage::Game)
             ->setContentType(oboe::ContentType::Music)
             ->setSpatializationBehavior(oboe::SpatializationBehavior::Never)
             ->setChannelCount(2)
             ->setDataCallback(this)
             ->setErrorCallback(this);
        };

        auto tryOpenExclusive = [this, &configureBase](int32_t deviceId, int32_t sampleRate) -> bool {
            static constexpr oboe::AudioFormat kProbeFormats[] = {
                oboe::AudioFormat::Float,
                oboe::AudioFormat::I16,
                oboe::AudioFormat::I32,
                oboe::AudioFormat::I24,
                oboe::AudioFormat::Unspecified,
            };
            for (oboe::AudioFormat probeFmt : kProbeFormats) {
                oboe::AudioStreamBuilder b;
                configureBase(b);
                b.setSharingMode(oboe::SharingMode::Exclusive)
                 ->setFormat(probeFmt);
                if (deviceId > 0) {
                    b.setDeviceId(deviceId);
                }
                if (sampleRate > 0) {
                    b.setSampleRate(sampleRate);
                }
                oboe::Result r = b.openStream(mStream);
                if (r == oboe::Result::OK && mStream &&
                    mStream->getSharingMode() == oboe::SharingMode::Exclusive &&
                    toStreamFormat(mStream->getFormat()) >= 0) {
                    return true;
                }
                LOGI("Exclusive %s unavailable (dev=%d, sr=%d, res=%s, mode=%s, fmt=%s)",
                     oboe::convertToText(probeFmt),
                     deviceId,
                     sampleRate,
                     oboe::convertToText(r),
                     mStream ? oboe::convertToText(mStream->getSharingMode()) : "none",
                     mStream ? oboe::convertToText(mStream->getFormat()) : "none");
                if (mStream) {
                    mStream->close();
                    mStream.reset();
                }
            }
            return false;
        };

        // Multi-format native Exclusive cascade targeting the attached DAC / wired sink first.
        bool opened = false;
        if (mPreferredSampleRate > 0) {
            opened = tryOpenExclusive(mPreferredDeviceId, mPreferredSampleRate);
        }
        if (!opened) {
            opened = tryOpenExclusive(mPreferredDeviceId, oboe::kUnspecified);
        }
        if (!opened && mPreferredDeviceId > 0) {
            opened = tryOpenExclusive(oboe::kUnspecified, oboe::kUnspecified);
        }

        oboe::Result r = oboe::Result::OK;
        if (!opened) {
            auto tryOpenShared = [this, &configureBase](int32_t deviceId, int32_t sampleRate) -> oboe::Result {
                oboe::AudioStreamBuilder b;
                configureBase(b);
                b.setSharingMode(oboe::SharingMode::Shared)
                 ->setFormat(oboe::AudioFormat::Float)
                 ->setFormatConversionAllowed(true)
                 ->setChannelConversionAllowed(true)
                 ->setSampleRateConversionQuality(oboe::SampleRateConversionQuality::Medium);
                if (deviceId > 0) {
                    b.setDeviceId(deviceId);
                }
                if (sampleRate > 0) {
                    b.setSampleRate(sampleRate);
                }
                oboe::Result res = b.openStream(mStream);
                if (res != oboe::Result::OK || !mStream) {
                    if (mStream) {
                        mStream->close();
                        mStream.reset();
                    }
                }
                return res;
            };

            if (mPreferredDeviceId > 0 || mPreferredSampleRate > 0) {
                r = tryOpenShared(mPreferredDeviceId, mPreferredSampleRate);
            }
            if (!mStream) {
                r = tryOpenShared(oboe::kUnspecified, oboe::kUnspecified);
            }
            if (r != oboe::Result::OK || !mStream) {
                LOGE("Failed to open Oboe stream (Shared fallback): %s", oboe::convertToText(r));
                return false;
            }
        }

        uint32_t maxFrames = soundgig_max_supported_frames();
        if (maxFrames == 0) {
            maxFrames = 16384;
        }
        mMaxSupportedFrames.store(maxFrames, std::memory_order_release);

        int32_t fmt = toStreamFormat(mStream->getFormat());
        if (fmt < 0) fmt = kFmtFloat;
        if (fmt != kFmtFloat) {
            const size_t needed = static_cast<size_t>(maxFrames) * 2u;
            if (mScratchFloat.size() < needed) {
                mScratchFloat.assign(needed, 0.0f);
            }
        }
        mStreamFormat.store(fmt, std::memory_order_release);

        bool newIsExclusive = (mStream->getSharingMode() == oboe::SharingMode::Exclusive);
        int32_t burst = mStream->getFramesPerBurst();
        bool enableTuner = false;
        if (burst > 0) {
            int32_t maxAllowed = static_cast<int32_t>(maxFrames);
            int32_t targetBuf = burst * 2;
            switch (mBurstMode) {
                case 1: // Ultra-Low: 1x burst fixed
                    targetBuf = burst;
                    break;
                case 2: // Studio: 2x burst fixed
                    targetBuf = burst * 2;
                    break;
                case 3: // Safe Stage: 3x burst fixed
                    targetBuf = burst * 3;
                    break;
                default: // Auto: start tight and let LatencyTuner bump only on actual XRuns
                    targetBuf = newIsExclusive ? (burst * 2) : burst;
                    enableTuner = mStream->usesAAudio();
                    break;
            }
            if (targetBuf < burst) targetBuf = burst;
            if (targetBuf > maxAllowed) targetBuf = maxAllowed;
            mStream->setBufferSizeInFrames(targetBuf);

            if (enableTuner) {
                int32_t maxTunerBuf = std::min<int32_t>(maxAllowed, burst * (newIsExclusive ? 4 : 3));
                if (maxTunerBuf < targetBuf) maxTunerBuf = targetBuf;
                mLatencyTuner = std::make_unique<oboe::LatencyTuner>(*mStream, maxTunerBuf);
                mLatencyTuner->setMinimumBufferSize(targetBuf);
                mLatencyTuner->setBufferSizeIncrement(burst);
            }
        }
        mUseLatencyTuner.store(enableTuner && mLatencyTuner != nullptr, std::memory_order_release);

        // Enable ADPF / device CPU performance hint before starting stream (Oboe 1.9.3).
        mStream->setPerformanceHintEnabled(true);

        int32_t newSampleRate = mStream->getSampleRate();
        int32_t newBufferFrames = mStream->getBufferSizeInFrames();
        int32_t newDeviceId = mStream->getDeviceId();
        bool newIsAAudio = (mStream->getAudioApi() == oboe::AudioApi::AAudio);
        bool newIsLowLatency = (mStream->getPerformanceMode() == oboe::PerformanceMode::LowLatency);
        bool newIsMMap = oboe::OboeExtensions::isMMapUsed(mStream.get());
        mBufferFrames.store(newBufferFrames, std::memory_order_release);
        mFramesPerBurst.store(burst > 0 ? burst : 0, std::memory_order_release);
        mActualDeviceId.store(newDeviceId > 0 ? newDeviceId : 0, std::memory_order_release);
        mIsMMap.store(newIsMMap, std::memory_order_release);
        mIsAAudio.store(newIsAAudio, std::memory_order_release);
        mIsExclusive.store(newIsExclusive, std::memory_order_release);
        mIsLowLatency.store(newIsLowLatency, std::memory_order_release);

        {
            // Hold unique_lock while stream is stopped/closed so JNI setters cannot interleave.
            std::unique_lock<std::shared_mutex> elock(mEngineLock);
            bool canReuse = preserveEngine && mEngine != nullptr &&
                newSampleRate == mSampleRate.load(std::memory_order_acquire);
            if (!canReuse) {
                if (mEngine) {
                    soundgig_engine_destroy(mEngine);
                    mEngine = nullptr;
                }
                mSampleRate.store(newSampleRate, std::memory_order_release);
                mEngine = soundgig_engine_create(static_cast<float>(newSampleRate));
                if (mEngine) {
                    std::string banksCsv;
                    std::string userBanksDir;
                    std::string patchJson;
                    std::string banksDir;
                    std::string fxJson;
                    float masterGain = 2.85056f;
                    bool hasPerf = false;
                    uint8_t scaleIdx = 0, scaleRoot = 0, velCurveIdx = 0;
                    bool hasArp = false, arpEnabled = false, arpLatch = false;
                    uint8_t arpPat = 0, arpDiv = 1, arpOct = 1;
                    float arpBpm = 120.0f, arpGate = 0.75f, arpSwing = 0.0f;
                    bool hasDrone = false, droneEnabled = false;
                    uint8_t droneRoot = 36, droneProfile = 0;
                    float droneVol = 0.45f, droneBright = 950.0f;
                    bool hasCue = false, splitMonoCue = false, clickEnabled = false;
                    float clickBpm = 120.0f, clickGain = 0.5f;
                    bool speakerRelief = false;
                    {
                        std::lock_guard<std::mutex> clk(mCacheMutex);
                        banksCsv = mAvailableBanksCsv;
                        userBanksDir = mUserBanksDir;
                        patchJson = mLastPatchJson;
                        banksDir = mLastBanksDir;
                        fxJson = mLastFxJson;
                        masterGain = mLastMasterGain;
                        hasPerf = mHasPerf;
                        scaleIdx = mScaleIdx;
                        scaleRoot = mScaleRoot;
                        velCurveIdx = mVelCurveIdx;
                        hasArp = mHasArp;
                        arpEnabled = mArpEnabled;
                        arpLatch = mArpLatch;
                        arpPat = mArpPat;
                        arpDiv = mArpDiv;
                        arpOct = mArpOct;
                        arpBpm = mArpBpm;
                        arpGate = mArpGate;
                        arpSwing = mArpSwing;
                        hasDrone = mHasDrone;
                        droneEnabled = mDroneEnabled;
                        droneRoot = mDroneRoot;
                        droneProfile = mDroneProfile;
                        droneVol = mDroneVol;
                        droneBright = mDroneBright;
                        hasCue = mHasCue;
                        splitMonoCue = mSplitMonoCue;
                        clickEnabled = mClickEnabled;
                        clickBpm = mClickBpm;
                        clickGain = mClickGain;
                        speakerRelief = mSpeakerRelief;
                    }
                    if (!banksCsv.empty()) {
                        soundgig_register_available_banks(mEngine, banksCsv.c_str());
                    }
                    if (!userBanksDir.empty()) {
                        soundgig_register_user_banks_dir(mEngine, userBanksDir.c_str());
                    }
                    if (!patchJson.empty() && !banksDir.empty()) {
                        soundgig_sync_studio_patch(mEngine, patchJson.c_str(), banksDir.c_str());
                    }
                    if (!fxJson.empty()) {
                        soundgig_set_fx_json(mEngine, fxJson.c_str());
                    }
                    soundgig_set_master_volume(mEngine, masterGain);
                    if (hasPerf) {
                        soundgig_set_performance(mEngine, scaleIdx, scaleRoot, velCurveIdx);
                    }
                    if (hasArp) {
                        soundgig_set_arp(mEngine, arpEnabled, arpLatch, arpPat, arpDiv, arpBpm, arpOct, arpGate, arpSwing);
                    }
                    if (hasDrone) {
                        soundgig_set_drone_profile(mEngine, droneProfile);
                        soundgig_set_drone(mEngine, droneEnabled, droneRoot, droneVol, droneBright);
                    }
                    if (hasCue) {
                        soundgig_set_cue_routing(mEngine, splitMonoCue, clickEnabled, clickBpm, clickGain);
                    }
                    if (speakerRelief) {
                        soundgig_set_speaker_relief(mEngine, true);
                    }
                }
            }
        }

        mRenderTimingCounter = 0;
        r = mStream->requestStart();
        if (r != oboe::Result::OK) {
            LOGE("Failed to start Oboe stream: %s", oboe::convertToText(r));
            closeStreamLocked();
            return false;
        }

        mRetryAttempts.store(0, std::memory_order_relaxed);
        LOGI("Oboe started: %d Hz, burst=%d, buf=%d, dev=%d, burstMode=%d, api=%s, sharing=%s, fmt=%s, mmap=%d, perf=%s",
             mSampleRate.load(std::memory_order_relaxed), burst,
             newBufferFrames,
             newDeviceId,
             mBurstMode,
             newIsAAudio ? "AAudio" : "OpenSLES",
             newIsExclusive ? "Exclusive" : "Shared",
             formatNameFor(fmt),
             newIsMMap ? 1 : 0,
             newIsLowLatency ? "LowLatency" : "Other");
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
        std::lock_guard<std::mutex> lock(mMutex);
        mShuttingDown.store(true, std::memory_order_release);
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
        const int32_t fmt = mStreamFormat.load(std::memory_order_acquire);
        const size_t sampleSize = bytesPerSampleForFormat(fmt);
        uint32_t reqFrames = static_cast<uint32_t>(numFrames);
        if (reqFrames > mMaxSupportedFrames.load(std::memory_order_acquire)) {
            // Reject frame counts exceeding the shared MAX_SUPPORTED_FRAMES contract before
            // invoking FFI, zero-filling output so stale buffer memory is never played.
            std::memset(audioData, 0, static_cast<size_t>(numFrames) * 2u * sampleSize);
            return oboe::DataCallbackResult::Continue;
        }
        // Non-blocking try_to_lock: never stalls the real-time audio thread, yet guarantees
        // mEngine cannot be destroyed concurrently while render is executing.
        std::shared_lock<std::shared_mutex> lk(mEngineLock, std::try_to_lock);
        if (lk.owns_lock() && mEngine) {
            const size_t totalSamples = static_cast<size_t>(reqFrames) * 2u;
            const bool needsScratch = (fmt != kFmtFloat);
            const bool canRenderScratch = needsScratch && mScratchFloat.size() >= totalSamples;
            float* renderDst = needsScratch ? mScratchFloat.data() : static_cast<float*>(audioData);
            if (!needsScratch || canRenderScratch) {
                if ((mRenderTimingCounter++ & 15u) == 0u) {
                    auto t0 = std::chrono::steady_clock::now();
                    soundgig_engine_render(mEngine, renderDst, reqFrames);
                    auto us = std::chrono::duration_cast<std::chrono::microseconds>(
                        std::chrono::steady_clock::now() - t0
                    ).count();
                    mRenderUs.store(static_cast<uint32_t>(us), std::memory_order_relaxed);
                } else {
                    soundgig_engine_render(mEngine, renderDst, reqFrames);
                }
                if (fmt == kFmtI16) {
                    int16_t* out = static_cast<int16_t*>(audioData);
                    for (size_t i = 0; i < totalSamples; ++i) {
                        out[i] = static_cast<int16_t>(clampUnitFinite(renderDst[i]) * 32767.0f);
                    }
                } else if (fmt == kFmtI24) {
                    uint8_t* out = static_cast<uint8_t*>(audioData);
                    for (size_t i = 0; i < totalSamples; ++i) {
                        int32_t v = static_cast<int32_t>(clampUnitFinite(renderDst[i]) * 8388607.0f);
                        out[i * 3u + 0u] = static_cast<uint8_t>(v & 0xFF);
                        out[i * 3u + 1u] = static_cast<uint8_t>((v >> 8) & 0xFF);
                        out[i * 3u + 2u] = static_cast<uint8_t>((v >> 16) & 0xFF);
                    }
                } else if (fmt == kFmtI32) {
                    int32_t* out = static_cast<int32_t*>(audioData);
                    for (size_t i = 0; i < totalSamples; ++i) {
                        out[i] = static_cast<int32_t>(
                            static_cast<double>(clampUnitFinite(renderDst[i])) * 2147483647.0
                        );
                    }
                }
            } else {
                std::memset(audioData, 0, totalSamples * sampleSize);
            }
        } else {
            std::memset(audioData, 0, static_cast<size_t>(reqFrames) * 2u * sampleSize);
        }
        if (mUseLatencyTuner.load(std::memory_order_acquire) && mLatencyTuner) {
            mLatencyTuner->tune();
        }
        return oboe::DataCallbackResult::Continue;
    }

    void onErrorAfterClose(oboe::AudioStream* /*stream*/, oboe::Result error) override {
        LOGE("Oboe stream error after close: %s — scheduling off-callback restart", oboe::convertToText(error));
        scheduleOffCallbackRestart();
    }

    float latencyMs() const {
        std::lock_guard<std::mutex> lock(mMutex);
        if (!mStream) return 0.0f;
        auto res = mStream->calculateLatencyMillis();
        if (res) return static_cast<float>(res.value());
        int32_t sr = mStream->getSampleRate();
        int32_t buf = mStream->getBufferSizeInFrames();
        return sr > 0 ? (static_cast<float>(buf) / static_cast<float>(sr)) * 1000.0f : 0.0f;
    }

    bool restartStream() {
        std::lock_guard<std::mutex> lock(mMutex);
        if (mShuttingDown.load(std::memory_order_acquire)) {
            return false;
        }
        return startLocked(/*preserveEngine=*/true);
    }

    int32_t sampleRate() const { return mSampleRate.load(std::memory_order_acquire); }
    int32_t bufferFrames() const {
        std::lock_guard<std::mutex> lock(mMutex);
        if (mStream) {
            int32_t live = mStream->getBufferSizeInFrames();
            if (live > 0) return live;
        }
        return mBufferFrames.load(std::memory_order_acquire);
    }
    int32_t framesPerBurst() const { return mFramesPerBurst.load(std::memory_order_acquire); }
    int32_t burstMode() const {
        std::lock_guard<std::mutex> lock(mMutex);
        return mBurstMode;
    }
    int32_t streamDeviceId() const { return mActualDeviceId.load(std::memory_order_acquire); }
    bool isMMap() const { return mIsMMap.load(std::memory_order_acquire); }
    const char* formatName() const { return formatNameFor(mStreamFormat.load(std::memory_order_acquire)); }
    bool isAAudio() const { return mIsAAudio.load(std::memory_order_acquire); }
    bool isExclusive() const { return mIsExclusive.load(std::memory_order_acquire); }
    bool isLowLatency() const { return mIsLowLatency.load(std::memory_order_acquire); }
    int32_t xrunCount() const {
        std::lock_guard<std::mutex> lock(mMutex);
        if (!mStream) return 0;
        auto res = mStream->getXRunCount();
        return res ? res.value() : 0;
    }
    uint32_t renderUs() const { return mRenderUs.load(std::memory_order_relaxed); }
    SgEngine* engine() const { return mEngine; }
    std::shared_mutex& engineLock() { return mEngineLock; }
    void setAvailableBanksCsv(const char* csv) {
        std::string csvCopy = csv ? csv : "";
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mAvailableBanksCsv = csvCopy;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine && !csvCopy.empty()) {
            soundgig_register_available_banks(mEngine, csvCopy.c_str());
        }
    }

    static bool looksLikeJsonObject(const char* s) {
        if (!s) return false;
        while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') ++s;
        return *s == '{';
    }

    void registerUserBanksDirAndCache(const char* dir) {
        if (!dir || dir[0] == '\0') return;
        std::string dirCopy(dir);
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mUserBanksDir = dirCopy;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_register_user_banks_dir(mEngine, dirCopy.c_str());
        }
    }

    void setPerformanceAndCache(uint8_t scaleIdx, uint8_t scaleRoot, uint8_t velCurveIdx) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mHasPerf = true;
            mScaleIdx = scaleIdx;
            mScaleRoot = scaleRoot;
            mVelCurveIdx = velCurveIdx;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_set_performance(mEngine, scaleIdx, scaleRoot, velCurveIdx);
        }
    }

    void setArpAndCache(bool enabled, bool latch, uint8_t patIdx, uint8_t divIdx, float bpm, uint8_t octaves, float gate, float swing) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mHasArp = true;
            mArpEnabled = enabled;
            mArpLatch = latch;
            mArpPat = patIdx;
            mArpDiv = divIdx;
            mArpBpm = bpm;
            mArpOct = octaves;
            mArpGate = gate;
            mArpSwing = swing;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_set_arp(mEngine, enabled, latch, patIdx, divIdx, bpm, octaves, gate, swing);
        }
    }

    void setDroneAndCache(bool enabled, uint8_t root, float vol, float brightness) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mHasDrone = true;
            mDroneEnabled = enabled;
            mDroneRoot = root;
            mDroneVol = vol;
            mDroneBright = brightness;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_set_drone(mEngine, enabled, root, vol, brightness);
        }
    }

    void setDroneProfileAndCache(uint8_t profile) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mHasDrone = true;
            mDroneProfile = profile;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_set_drone_profile(mEngine, profile);
        }
    }

    void setSpeakerReliefAndCache(bool enabled) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mSpeakerRelief = enabled;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_set_speaker_relief(mEngine, enabled);
        }
    }

    void setCueRoutingAndCache(bool splitMonoCue, bool clickEnabled, float clickBpm, float clickGain) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mHasCue = true;
            mSplitMonoCue = splitMonoCue;
            mClickEnabled = clickEnabled;
            mClickBpm = clickBpm;
            mClickGain = clickGain;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (mEngine) {
            soundgig_set_cue_routing(mEngine, splitMonoCue, clickEnabled, clickBpm, clickGain);
        }
    }

    bool syncStudioPatchAndCache(const char* payloadJson, const char* banksDir) {
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (!mEngine) {
            if (looksLikeJsonObject(payloadJson) && banksDir && banksDir[0] != '\0') {
                std::lock_guard<std::mutex> clk(mCacheMutex);
                mLastPatchJson = payloadJson;
                mLastBanksDir = banksDir;
            }
            return false;
        }
        bool ok = soundgig_sync_studio_patch(mEngine, payloadJson, banksDir);
        if (ok) {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            if (payloadJson) mLastPatchJson = payloadJson;
            if (banksDir) mLastBanksDir = banksDir;
        }
        return ok;
    }

    bool setFxJsonAndCache(const char* fxJson) {
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
        if (!mEngine) {
            if (looksLikeJsonObject(fxJson)) {
                std::lock_guard<std::mutex> clk(mCacheMutex);
                mLastFxJson = fxJson;
            }
            return false;
        }
        bool ok = soundgig_set_fx_json(mEngine, fxJson);
        if (ok) {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            if (fxJson) mLastFxJson = fxJson;
        }
        return ok;
    }

    void setMasterVolumeAndCache(float gain) {
        {
            std::lock_guard<std::mutex> clk(mCacheMutex);
            mLastMasterGain = gain;
        }
        std::shared_lock<std::shared_mutex> elock(mEngineLock);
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

    // Lock order: mMutex -> mEngineLock -> mCacheMutex.
    // onAudioReady() must NEVER lock mMutex or mCacheMutex, and mCacheMutex must NEVER be held across Rust FFI calls.
    mutable std::mutex mMutex;
    std::shared_mutex mEngineLock;
    mutable std::mutex mCacheMutex;
    std::shared_ptr<oboe::AudioStream> mStream;
    std::unique_ptr<oboe::LatencyTuner> mLatencyTuner;
    int32_t mPreferredDeviceId = oboe::kUnspecified;
    int32_t mPreferredSampleRate = oboe::kUnspecified;
    int32_t mBurstMode = 0;
    SgEngine* mEngine = nullptr;
    std::string mAvailableBanksCsv;
    std::string mUserBanksDir;
    std::string mLastPatchJson;
    std::string mLastBanksDir;
    std::string mLastFxJson;
    float mLastMasterGain = 2.85056f;
    bool mHasPerf = false;
    uint8_t mScaleIdx = 0;
    uint8_t mScaleRoot = 0;
    uint8_t mVelCurveIdx = 0;
    bool mHasArp = false;
    bool mArpEnabled = false;
    bool mArpLatch = false;
    uint8_t mArpPat = 0;
    uint8_t mArpDiv = 1;
    uint8_t mArpOct = 1;
    float mArpBpm = 120.0f;
    float mArpGate = 0.75f;
    float mArpSwing = 0.0f;
    bool mHasDrone = false;
    bool mDroneEnabled = false;
    uint8_t mDroneRoot = 36;
    uint8_t mDroneProfile = 0;
    float mDroneVol = 0.45f;
    float mDroneBright = 950.0f;
    bool mHasCue = false;
    bool mSplitMonoCue = false;
    bool mClickEnabled = false;
    float mClickBpm = 120.0f;
    float mClickGain = 0.5f;
    bool mSpeakerRelief = false;
    std::atomic<int32_t> mSampleRate{48000};
    std::atomic<int32_t> mBufferFrames{192};
    std::atomic<int32_t> mFramesPerBurst{96};
    std::atomic<uint32_t> mMaxSupportedFrames{16384};
    std::vector<float> mScratchFloat;
    std::atomic<int32_t> mStreamFormat{kFmtFloat};
    std::atomic<int32_t> mActualDeviceId{0};
    std::atomic<bool> mIsMMap{false};
    std::atomic<bool> mUseLatencyTuner{false};
    std::atomic<bool> mIsAAudio{true};
    std::atomic<bool> mIsExclusive{false};
    std::atomic<bool> mIsLowLatency{true};
    std::atomic<uint32_t> mRenderUs{0};
    uint32_t mRenderTimingCounter = 0;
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

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_restartStream(JNIEnv*, jobject) {
    return gOboe.restartStream() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setRouteConfig(JNIEnv*, jobject, jint deviceId, jint sampleRate, jint burstMode) {
    gOboe.setRouteConfig(static_cast<int32_t>(deviceId), static_cast<int32_t>(sampleRate), static_cast<int32_t>(burstMode));
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_configureAudioRoute(JNIEnv*, jobject, jint deviceId, jint sampleRate, jint burstMode) {
    return gOboe.configureAndRestart(
        static_cast<int32_t>(deviceId),
        static_cast<int32_t>(sampleRate),
        static_cast<int32_t>(burstMode)
    ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_getStreamDeviceId(JNIEnv*, jobject) {
    return static_cast<jint>(gOboe.streamDeviceId());
}

JNIEXPORT jint JNICALL
Java_com_soundgig_app_NativeAudio_getBurstMode(JNIEnv*, jobject) {
    return static_cast<jint>(gOboe.burstMode());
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
        soundgig_note_on(eng, clampU8(note, 0, 127), clampU8(vel, 0, 127));
    }
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_noteOff(JNIEnv*, jobject, jint note) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_note_off(eng, clampU8(note, 0, 127));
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
Java_com_soundgig_app_NativeAudio_filterCutoffScale(JNIEnv*, jobject, jfloat scale, jfloat resonance) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    if (auto* eng = gOboe.engine()) {
        soundgig_filter_cutoff_scale(eng, scale, resonance);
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
    gOboe.setDroneAndCache(enabled == JNI_TRUE, clampU8(root, 0, 127), vol, brightness);
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setDroneProfile(
    JNIEnv*, jobject, jint profile
) {
    gOboe.setDroneProfileAndCache(clampU8(profile, 0, 11));
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setSpeakerRelief(
    JNIEnv*, jobject, jboolean enabled
) {
    gOboe.setSpeakerReliefAndCache(enabled == JNI_TRUE);
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setPerformance(
    JNIEnv*, jobject, jint scaleIdx, jint scaleRoot, jint velCurveIdx
) {
    gOboe.setPerformanceAndCache(
        clampU8(scaleIdx, 0, 255),
        clampU8(scaleRoot, 0, 11),
        clampU8(velCurveIdx, 0, 255)
    );
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setArp(
    JNIEnv*, jobject, jboolean enabled, jboolean latch, jint patIdx,
    jint divIdx, jfloat bpm, jint octaves, jfloat gate, jfloat swing
) {
    gOboe.setArpAndCache(
        enabled == JNI_TRUE, latch == JNI_TRUE,
        clampU8(patIdx, 0, 5), clampU8(divIdx, 0, 5),
        bpm, clampU8(octaves, 1, 4), gate, swing
    );
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_setCueRouting(
    JNIEnv*, jobject, jboolean splitMonoCue, jboolean clickEnabled, jfloat clickBpm, jfloat clickGain
) {
    gOboe.setCueRoutingAndCache(
        splitMonoCue == JNI_TRUE, clickEnabled == JNI_TRUE, clickBpm, clickGain
    );
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_swapPatchJson(
    JNIEnv* env, jobject, jstring patchJson, jstring banksDir
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    JniUtfChars json(env, patchJson);
    JniUtfChars dir(env, banksDir);
    if (!json || !dir) return JNI_FALSE;
    return soundgig_swap_patch_json(eng, json.get(), dir.get()) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_registerAvailableBanks(JNIEnv* env, jobject, jstring csv) {
    JniUtfChars s(env, csv);
    if (!s) return;
    gOboe.setAvailableBanksCsv(s.get());
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_resolveBanksForPatch(JNIEnv* env, jobject, jstring payloadJson) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return safeNewStringUtf(env, "");
    JniUtfChars json(env, payloadJson);
    if (!json) return safeNewStringUtf(env, "");
    char buf[1024];
    buf[0] = '\0';
    soundgig_resolve_patch_banks(eng, json.get(), reinterpret_cast<uint8_t*>(buf), sizeof(buf));
    return safeNewStringUtf(env, buf);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_resolveBankForInst(JNIEnv* env, jobject, jstring inst) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return safeNewStringUtf(env, "");
    JniUtfChars s(env, inst);
    if (!s) return safeNewStringUtf(env, "");
    char buf[256];
    buf[0] = '\0';
    soundgig_resolve_bank_for_inst(eng, s.get(), reinterpret_cast<uint8_t*>(buf), sizeof(buf));
    return safeNewStringUtf(env, buf);
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_syncStudioPatch(
    JNIEnv* env, jobject, jstring payloadJson, jstring banksDir
) {
    JniUtfChars json(env, payloadJson);
    JniUtfChars dir(env, banksDir);
    if (!json || !dir) return JNI_FALSE;
    return gOboe.syncStudioPatchAndCache(json.get(), dir.get()) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_playBankNote(
    JNIEnv* env, jobject, jstring inst, jint note, jint vel, jfloat gain, jstring banksDir
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    JniUtfChars instStr(env, inst);
    JniUtfChars dir(env, banksDir);
    if (!instStr || !dir) return JNI_FALSE;
    return soundgig_play_bank_note(
        eng, instStr.get(),
        clampU8(note, 0, 127), clampU8(vel, 0, 127), gain, dir.get()
    ) ? JNI_TRUE : JNI_FALSE;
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
        soundgig_stop_bank_note(eng, clampU8(note, 0, 127));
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
    JniUtfChars json(env, fxJson);
    if (!json) return JNI_FALSE;
    return gOboe.setFxJsonAndCache(json.get()) ? JNI_TRUE : JNI_FALSE;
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
    JniUtfChars cpath(env, path);
    if (!cpath) return JNI_FALSE;
    return soundgig_recorder_start(eng, cpath.get()) ? JNI_TRUE : JNI_FALSE;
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
    // Snapshot stream telemetry BEFORE acquiring mEngineLock (lock order: mMutex -> mEngineLock).
    const float latMs = gOboe.latencyMs();
    const uint32_t renderUsVal = gOboe.renderUs();
    const int32_t sampleRateVal = gOboe.sampleRate();
    const int32_t bufferFramesVal = gOboe.bufferFrames();
    const int32_t burstVal = gOboe.framesPerBurst();
    const int32_t burstModeVal = gOboe.burstMode();
    const int32_t streamDeviceIdVal = gOboe.streamDeviceId();
    const int32_t xrunVal = gOboe.xrunCount();
    const bool aaudioVal = gOboe.isAAudio();
    const bool exclusiveVal = gOboe.isExclusive();
    const bool lowLatVal = gOboe.isLowLatency();
    const bool mmapVal = gOboe.isMMap();
    const char* fmtLabel = gOboe.formatName();

    uint32_t voices = 0;
    float pl = 0.0f, pr = 0.0f, ramMb = 0.0f;
    uint32_t loadedBanks = 0;
    uint64_t heldLo = 0, heldHi = 0;
    {
        std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
        if (auto* eng = gOboe.engine()) {
            soundgig_get_telemetry_ex(
                eng, &voices, &pl, &pr, &ramMb, &loadedBanks, &heldLo, &heldHi
            );
        }
    }
    uint32_t lo0 = static_cast<uint32_t>(heldLo & 0xFFFFFFFFULL);
    uint32_t lo1 = static_cast<uint32_t>(heldLo >> 32);
    uint32_t hi0 = static_cast<uint32_t>(heldHi & 0xFFFFFFFFULL);
    uint32_t hi1 = static_cast<uint32_t>(heldHi >> 32);
    const char* deviceLabel = aaudioVal
        ? (exclusiveVal ? "Android Oboe AAudio (Exclusive)" : "Android Oboe AAudio (Shared)")
        : "Android OpenSL ES";
    const char* sharingLabel = exclusiveVal ? "Exclusive" : "Shared";
    const char* perfLabel = lowLatVal ? "LowLatency" : "Other";
    char buf[768];
    std::snprintf(
        buf, sizeof(buf),
        "{\"activeVoices\":%u,\"peakL\":%.4f,\"peakR\":%.4f,\"renderUs\":%u,"
        "\"latencyMs\":%.2f,\"sampleRate\":%d,\"bufferFrames\":%d,"
        "\"framesPerBurst\":%d,\"burstMode\":%d,\"streamDeviceId\":%d,"
        "\"sharingMode\":\"%s\",\"audioFormat\":\"%s\",\"mmap\":%s,"
        "\"performanceMode\":\"%s\",\"xrunCount\":%d,"
        "\"ramMb\":%.1f,\"ramBudgetMb\":512.0,\"audioDevice\":\"%s\","
        "\"heldNotesLo\":%u,\"heldNotesHi\":%u,\"heldNotes2\":%u,\"heldNotes3\":%u,"
        "\"loadedBanks\":%u,\"totalBanks\":342}",
        voices, pl, pr, renderUsVal,
        latMs, sampleRateVal, bufferFramesVal,
        burstVal, burstModeVal, streamDeviceIdVal,
        sharingLabel, fmtLabel, mmapVal ? "true" : "false",
        perfLabel, xrunVal,
        ramMb, deviceLabel,
        lo0, lo1, hi0, hi1, loadedBanks
    );
    return safeNewStringUtf(env, buf);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_androidMachineCode(JNIEnv* env, jobject, jstring androidId) {
    char buf[128];
    buf[0] = '\0';
    JniUtfChars id(env, androidId);
    if (id) {
        soundgig_android_machine_code(id.get(), reinterpret_cast<uint8_t*>(buf), sizeof(buf));
    }
    return safeNewStringUtf(env, buf);
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_licenseEntitlementJson(
    JNIEnv* env, jobject, jstring vaultJson, jstring machineCode, jlong now
) {
    char buf[16384 + 1];
    buf[0] = '\0';
    JniUtfChars vault(env, vaultJson);
    JniUtfChars code(env, machineCode);
    if (!vault || !code) {
        return safeNewStringUtf(env, buf);
    }
    soundgig_license_entitlement_json(
        vault.get(), code.get(), static_cast<int64_t>(now), reinterpret_cast<uint8_t*>(buf), sizeof(buf)
    );
    return safeNewStringUtf(env, buf);
}

JNIEXPORT void JNICALL
Java_com_soundgig_app_NativeAudio_registerUserBanksDir(JNIEnv* env, jobject, jstring dirPath) {
    if (dirPath == nullptr) return;
    JniUtfChars p(env, dirPath);
    if (!p) return;
    gOboe.registerUserBanksDirAndCache(p.get());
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
    return safeNewStringUtf(env, out.c_str());
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_listSf2PresetsJson(JNIEnv* env, jobject, jstring path) {
    JniUtfChars p(env, path);
    if (!p) return safeNewStringUtf(env, "[]");
    std::string out(131072, '\0');
    size_t n = soundgig_list_sf2_presets(p.get(), reinterpret_cast<uint8_t*>(out.data()), out.size());
    out.resize(n);
    return safeNewStringUtf(env, n > 0 ? out.c_str() : "[]");
}

JNIEXPORT jstring JNICALL
Java_com_soundgig_app_NativeAudio_importUserSoundJson(
    JNIEnv* env, jobject, jstring srcPath, jstring kind,
    jint bank, jint program, jint rootNote, jstring name
) {
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng || srcPath == nullptr || kind == nullptr) {
        return safeNewStringUtf(env, "{\"ok\":false,\"error\":\"engine_not_ready\"}");
    }
    JniUtfChars sp(env, srcPath);
    JniUtfChars kp(env, kind);
    JniUtfChars np(env, name);
    if (!sp || !kp || (name != nullptr && !np)) {
        return safeNewStringUtf(env, "{\"ok\":false,\"error\":\"invalid_string_arg\"}");
    }
    char buf[2048];
    buf[0] = '\0';
    size_t n = soundgig_import_user_sound(
        eng, sp.get(), kp.get(),
        static_cast<uint16_t>(bank < 0 ? 0 : (bank > 65535 ? 65535 : bank)),
        static_cast<uint16_t>(program < 0 ? 0 : (program > 65535 ? 65535 : program)),
        clampU8(rootNote, 0, 127),
        np ? np.get() : "", reinterpret_cast<uint8_t*>(buf), sizeof(buf)
    );
    return safeNewStringUtf(env, n > 0 ? buf : "{\"ok\":false,\"error\":\"import_failed\"}");
}

JNIEXPORT jboolean JNICALL
Java_com_soundgig_app_NativeAudio_deleteUserBank(JNIEnv* env, jobject, jstring id) {
    JniUtfChars idp(env, id);
    if (!idp) return JNI_FALSE;
    std::shared_lock<std::shared_mutex> lk(gOboe.engineLock());
    auto* eng = gOboe.engine();
    if (!eng) return JNI_FALSE;
    return soundgig_delete_user_bank(eng, idp.get()) ? JNI_TRUE : JNI_FALSE;
}

} // extern "C"
