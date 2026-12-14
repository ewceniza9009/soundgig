# 1-Click Signed Release Android APK Build for SoundGig Studio (Studio UI + Native Rust Oboe + .sgig)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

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

Write-Host "3/4 Syncing .sgig banks..." -ForegroundColor Cyan
$androidBanksDir = Join-Path $androidDir "app\src\main\assets\banks"
$sourceBanksDir = Join-Path $root "assets\banks"
New-Item -ItemType Directory -Force -Path $androidBanksDir | Out-Null
robocopy $sourceBanksDir $androidBanksDir *.sgig /NFL /NDL /NJH /NJS /NC /NS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy .sgig banks failed" }

Write-Host "4/4 Building Signed Release APK..." -ForegroundColor Cyan
Push-Location $androidDir
.\gradlew.bat assembleRelease
if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease failed" }
Pop-Location

$distApkDir = Join-Path $root "dist-apk-test"
$outputApk = Join-Path $distApkDir "SoundGig-Studio-release.apk"
New-Item -ItemType Directory -Force -Path $distApkDir | Out-Null
Copy-Item (Join-Path $androidDir "app\build\outputs\apk\release\app-release.apk") $outputApk -Force
Write-Host "Done! Release APK ready at: $outputApk" -ForegroundColor Green
