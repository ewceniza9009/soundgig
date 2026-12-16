# Android Performance & Battery Harness (opt-in)

This document defines how to **measure** Android performance and battery on
SoundGig Studio before changing any code. It deliberately records conditions
rather than claiming results: `docs/perf-baseline.md` §4 states that Windows,
Android phone/tablet, and browser have not been benchmarked together and that
no Android baseline exists yet. Do not publish a "faster / longer battery"
claim until a session like this has been run and its conditions recorded.

## 1. What the harness is, and is not

- **Off by default.** It only runs for a launch with the `perf_harness` intent
  extra. Normal user sessions are untouched.
- **Control plane only.** It samples once per second on a private daemon
  thread. It adds no work to `Engine::render`, `onAudioReady`, the MIDI
  callback, or the JNI note fast paths. No gain, limiter, soft-clip, DSP,
  buffer, or stream-mode setting is changed.
- **No new permissions, no wake lock, no WebView bridge command.** Battery and
  screen state come from the sticky `ACTION_BATTERY_CHANGED` broadcast and
  `PowerManager.isInteractive`; engine stats come from the existing
  `sg_telemetry` payload already used by the HUD.
- **Logcat tags:** `SOUNDGIG_PERF` (one line per sample) and
  `SOUNDGIG_PERF_SUMMARY` (`session_start` plus a final JSON summary).

## 2. Start a session

Install a debug/test APK on the device, then:

```powershell
adb shell am force-stop com.soundgig.app
adb shell am start -n com.soundgig.app/.MainActivity --ez perf_harness true
```

Run one workload at a time. Suggested pairs for A/B comparison:

| Session | Workload | Purpose |
|---|---|---|
| Idle display | App open, screen on, no notes | Baseline display/WebView drain |
| Single patch | 1 held key, 1-layer patch, ~10 min | Light render load |
| Combi load | 3 held keys, 4-layer combi, ~10 min | Matches the N-1 pitch/polyphony pattern; perf only, not a noise test |
| Backgrounded | App sent to background after 2 min | Confirms `onStop` pause + cache trim |

Keep charging state, screen brightness, and connected devices the same across
the pairs you compare. Do not reset batterystats unless you are comfortable
with the device-specific implication; the harness' own battery delta does not
require a reset.

## 3. Capture the results

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\collect-android-perf.ps1
```

The script clears logcat, waits for you to finish the workload, then writes a
timestamped folder under `untracked/perf/` containing:

- `perf.log` — the `SOUNDGIG_PERF` samples and the final `SOUNDGIG_PERF_SUMMARY` JSON.
- `oboe.log` — `SOUNDGIG_OBOE` startup lines (sample rate, burst, buffer, AAudio vs OpenSL).
- `batterystats.txt`, `cpuinfo.txt`, `meminfo.txt`, `power.txt` — `adb shell dumpsys` snapshots.
- `SESSION.md` — a fill-in sheet for the conditions in `docs/perf-baseline.md` §4.

`untracked/perf/` is local-only: never commit it and never make a build depend
on it. To share a result, quote the recorded numbers in a PR or issue, not the
raw local folder.

## 4. Sample and summary fields

`SOUNDGIG_PERF` line (space-separated `key=value`, `na` when unavailable):

| Field | Meaning |
|---|---|
| `elapsedMs` | Milliseconds since harness start |
| `batteryPct` | Battery level from `EXTRA_LEVEL`/`EXTRA_SCALE` |
| `currentMa` | `BATTERY_PROPERTY_CURRENT_NOW` in mA (negative = discharge) |
| `tempC` | Battery temperature in °C |
| `charging` | Whether `EXTRA_PLUGGED` is nonzero |
| `screen` | `PowerManager.isInteractive()` |
| `renderUs` | Last native `renderUs` telemetry value |
| `sr`, `buf` | Native sample rate and Oboe buffer frames |
| `voices` | Active native voices |
| `ramMb`, `aaudio` | Native RAM estimate and whether the stream is AAudio |

`SOUNDGIG_PERF_SUMMARY` JSON adds `sampleCount`, `durationMs`, `screenOnMs`,
`batteryStartPct`, `batteryEndPct`, `batteryDropPct`, `currentMaAvg/Min/Max`,
`renderUsAvg/Max`, `peakVoices`, `sampleRate`, `bufferFrames`, and `aaAudio`.

## 5. Rules for interpreting a result

1. Record device model, Android version, Oboe/AAudio properties, sample rate,
   buffer size, power mode, and workload exactly as listed in
   `docs/perf-baseline.md` §4. A number without those conditions is not a baseline.
2. `pf1-hud-perf` is a DOM fixture invariant, not a live session measurement.
   This harness measures on-device behavior; neither substitutes for the other.
3. A single run is evidence for that device/session only. Repeat before claiming
   a trend, and keep A/B conditions identical.
4. This harness cannot tell you why a difference exists. Audio-path changes
   (Oboe performance mode, buffer sizing, stream usage) remain gated by the
   open N-1 investigation and require explicit owner approval; they must
   preserve clean external-speaker output and never touch gain, limiter, or
   soft-clip.
