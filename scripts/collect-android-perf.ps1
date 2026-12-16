<#
.SYNOPSIS
Collects an Android perf/battery session for SoundGig Studio.

.DESCRIPTION
Clears logcat, waits for the operator to run a workload with the perf_harness
intent extra (see docs/android-perf-battery-harness.md), then captures the
sampler log, Oboe startup log, and dumpsys snapshots into a timestamped folder
under untracked/perf/ (local-only; never commit).

.EXAMPLE
powershell -ExecutionPolicy Bypass -File .\scripts\collect-android-perf.ps1
#>
param(
    [string]$Package = "com.soundgig.app",
    [string]$OutputRoot = "untracked/perf"
)

$ErrorActionPreference = "Stop"

$adb = Get-Command adb -ErrorAction SilentlyContinue
if (-not $adb) {
    Write-Error "adb not found on PATH. Install Android platform-tools first."
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outDir = Join-Path (Join-Path (Get-Location) $OutputRoot) $stamp
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Write-Host "Clearing logcat..."
& adb logcat -c

Write-Host ""
Write-Host "Launch the session now:"
Write-Host "  adb shell am force-stop $Package"
Write-Host "  adb shell am start -n $Package/.MainActivity --ez perf_harness true"
Write-Host ""
Write-Host "Run one workload, then press Enter here to capture."
Read-Host "Press Enter when the session is complete" | Out-Null

Write-Host "Capturing logs and dumpsys snapshots..."
& adb logcat -d -s SOUNDGIG_PERF:I SOUNDGIG_PERF_SUMMARY:I | Out-File -FilePath (Join-Path $outDir "perf.log") -Encoding utf8
& adb logcat -d -s SOUNDGIG_OBOE:I SOUNDGIG_OBOE:E | Out-File -FilePath (Join-Path $outDir "oboe.log") -Encoding utf8
& adb shell dumpsys batterystats $Package | Out-File -FilePath (Join-Path $outDir "batterystats.txt") -Encoding utf8
& adb shell dumpsys cpuinfo | Out-File -FilePath (Join-Path $outDir "cpuinfo.txt") -Encoding utf8
& adb shell dumpsys meminfo $Package | Out-File -FilePath (Join-Path $outDir "meminfo.txt") -Encoding utf8
& adb shell dumpsys power | Out-File -FilePath (Join-Path $outDir "power.txt") -Encoding utf8

$session = @"
# Session $stamp

Fill in before comparing runs (docs/perf-baseline.md section 4):

- Device model / Android version:
- Oboe API (AAudio/OpenSL), sample rate, burst, buffer frames (see oboe.log):
- Power mode / screen brightness / charging state:
- Workload (patch, layers, held keys, duration):
- Any connected USB/Bluetooth MIDI or audio device:
- Notes / anomalies:

Files: perf.log, oboe.log, batterystats.txt, cpuinfo.txt, meminfo.txt, power.txt
"@
$session | Out-File -FilePath (Join-Path $outDir "SESSION.md") -Encoding utf8

Write-Host "Session captured to: $outDir"
