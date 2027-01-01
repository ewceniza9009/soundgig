# 1-Click Signed Thin Installer Android APK Build for SoundGig Studio (Studio UI + Native Rust Oboe + 5 starter .sgig)
param([switch]$FullBanks)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

# Silently load local signing env when present (never print secrets)
$localEnv = Join-Path $root "untracked\.env"
if (Test-Path $localEnv) {
    Get-Content $localEnv | ForEach-Object {
        if ($_ -match '^\s*([^#][^=]+)=(.*)$') {
            $k = $matches[1].Trim()
            $v = $matches[2].Trim().Trim('"')
            if (-not [Environment]::GetEnvironmentVariable($k, "Process")) {
                [Environment]::SetEnvironmentVariable($k, $v, "Process")
            }
        }
    }
}

function Resolve-AndroidNdkHome {
    foreach ($candidate in @($env:ANDROID_NDK_HOME, $env:ANDROID_NDK_ROOT)) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    $sdkRoots = @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT)
    if ($env:LOCALAPPDATA) {
        $sdkRoots += (Join-Path $env:LOCALAPPDATA "Android\Sdk")
    }
    foreach ($sdk in $sdkRoots) {
        if (-not $sdk) { continue }
        $ndkParent = Join-Path $sdk "ndk"
        if (Test-Path $ndkParent) {
            $latest = Get-ChildItem -Path $ndkParent -Directory |
                Sort-Object Name -Descending |
                Select-Object -First 1
            if ($latest) {
                return $latest.FullName
            }
        }
    }
    return $null
}

$ndkHome = Resolve-AndroidNdkHome
if (-not $ndkHome) {
    throw "Android NDK not found. Set ANDROID_NDK_HOME (or install NDK via Android SDK Manager)."
}

$hostTag = if ($IsLinux) { "linux-x86_64" } elseif ($IsMacOS) { "darwin-x86_64" } else { "windows-x86_64" }
$toolchainBin = Join-Path $ndkHome "toolchains\llvm\prebuilt\$hostTag\bin"
$arBin = if ($hostTag -eq "windows-x86_64") { "llvm-ar.exe" } else { "llvm-ar" }
$linkerBin = if ($hostTag -eq "windows-x86_64") { "aarch64-linux-android26-clang.cmd" } else { "aarch64-linux-android26-clang" }

if (-not $env:CARGO_TARGET_AARCH64_LINUX_ANDROID_AR) {
    $env:CARGO_TARGET_AARCH64_LINUX_ANDROID_AR = Join-Path $toolchainBin $arBin
}
if (-not $env:CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER) {
    $env:CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER = Join-Path $toolchainBin $linkerBin
}

Write-Host "1/4 Building SoundGig Studio UI bundle..." -ForegroundColor Cyan
$studioDir = Join-Path $root "studio"
$studioDist = Join-Path $studioDir "dist"
Push-Location $studioDir
npm run build
if ($LASTEXITCODE -ne 0) { throw "Vite build failed" }
Pop-Location

$androidDir = Join-Path $root "android"
$studioAssets = Join-Path $androidDir "app\src\main\assets\studio"
if (Test-Path $studioAssets) { Remove-Item $studioAssets -Recurse -Force }
New-Item -ItemType Directory -Force -Path $studioAssets | Out-Null
robocopy $studioDist $studioAssets /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy studio dist failed" }

$sourceTritonJson = Join-Path $root "assets\triton_programs.json"
if (-not (Test-Path $sourceTritonJson)) { throw "Missing single-source catalog: $sourceTritonJson" }
Copy-Item $sourceTritonJson (Join-Path $androidDir "app\src\main\assets\triton_programs.json") -Force

Write-Host "2/4 Building libsoundgig_ffi.so (arm64-v8a release)..." -ForegroundColor Cyan
Push-Location $root
cargo build --release --locked -p soundgig-ffi --target aarch64-linux-android
if ($LASTEXITCODE -ne 0) { throw "cargo android build failed" }
Pop-Location

$jniLibsDir = Join-Path $androidDir "app\src\main\jniLibs\arm64-v8a"
New-Item -ItemType Directory -Force -Path $jniLibsDir | Out-Null
Copy-Item (Join-Path $root "target\aarch64-linux-android\release\libsoundgig_ffi.so") (Join-Path $jniLibsDir "libsoundgig_ffi.so") -Force

$coreStarterBanks = @(
    "korg_acoustic_grand_piano.sgig",
    "korg_electric_piano_1.sgig",
    "eos_warmpad.sgig",
    "korg_string_ensemble_1.sgig",
    "sf_x5d_rock_organ.sgig"
)

Write-Host "3/4 Syncing .sgig banks ($(if ($FullBanks) { 'full offline corpus' } else { '5 core starter banks (Thin Installer)' }))..." -ForegroundColor Cyan
$androidBanksDir = Join-Path $androidDir "app\src\main\assets\banks"
$sourceBanksDir = Join-Path $root "assets\banks"
if (Test-Path $androidBanksDir) { Remove-Item $androidBanksDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $androidBanksDir | Out-Null
if ($FullBanks) {
    robocopy $sourceBanksDir $androidBanksDir *.sgig /NFL /NDL /NJH /NJS /NC /NS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy .sgig banks failed" }
} else {
    foreach ($bank in $coreStarterBanks) {
        $srcBank = Join-Path $sourceBanksDir $bank
        if (-not (Test-Path $srcBank)) { throw "Missing core starter bank: $srcBank" }
        Copy-Item $srcBank (Join-Path $androidBanksDir $bank) -Force
    }
}

Write-Host "4/4 Building Signed $(if ($FullBanks) { 'Full' } else { 'Thin Installer' }) Release APK..." -ForegroundColor Cyan
Push-Location $androidDir
if ($FullBanks) {
    .\gradlew.bat assembleRelease
} else {
    .\gradlew.bat assembleRelease -PthinApk=true
}
if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease failed" }
Pop-Location

$pkgJson = Get-Content (Join-Path $root "studio\package.json") -Raw | ConvertFrom-Json
$appVersion = if ($pkgJson.version) { $pkgJson.version } else { "dev" }
$distApkDir = Join-Path $root "dist-apk-test"
$outputApk = Join-Path $distApkDir "SoundGig-Studio-v$appVersion-release-test.apk"
New-Item -ItemType Directory -Force -Path $distApkDir | Out-Null
Copy-Item (Join-Path $androidDir "app\build\outputs\apk\release\app-release.apk") $outputApk -Force

$releaseCertSha256 = "ffe74061e9c9f35a638c04d5506575c87d0495440bb03a5502609e0284b1d05e"
$sdkRoot = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Android\Sdk" } else { $null }
$apksigner = if ($sdkRoot -and (Test-Path (Join-Path $sdkRoot "build-tools"))) {
    Get-ChildItem (Join-Path $sdkRoot "build-tools") -Recurse -Filter "apksigner.bat" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
} else { $null }
if (-not $apksigner) {
    throw "apksigner not found; refusing to hand over an unverified APK."
}
$certOutput = & $apksigner.FullName verify --print-certs $outputApk 2>&1 | Out-String
$certExit = $LASTEXITCODE
if ($certExit -ne 0 -or $certOutput -notmatch $releaseCertSha256) {
    throw "Release certificate verification failed for $outputApk (expected ffe74061...). Refusing to hand over a debug-signed APK."
}
Write-Host "Done! Signed Thin Installer release APK ready at: $outputApk" -ForegroundColor Green
