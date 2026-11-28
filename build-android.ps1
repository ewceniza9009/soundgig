# 1-Click Signed Release Android APK Build for SoundGig Studio (Studio UI + Native Rust Oboe + .sgig)
$ErrorActionPreference = "Stop"

Write-Host "1/4 Building SoundGig Studio UI bundle..." -ForegroundColor Cyan
Push-Location "d:\soundgig\studio"
npm run build
if ($LASTEXITCODE -ne 0) { throw "Vite build failed" }
Pop-Location

$studioAssets = "d:\soundgig\android\app\src\main\assets\studio"
if (Test-Path $studioAssets) { Remove-Item $studioAssets -Recurse -Force }
New-Item -ItemType Directory -Force -Path $studioAssets | Out-Null
robocopy "d:\soundgig\studio\dist" $studioAssets /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy studio dist failed" }

Write-Host "2/4 Building libsoundgig_ffi.so (arm64-v8a release)..." -ForegroundColor Cyan
Push-Location "d:\soundgig"
cargo build --release -p soundgig-ffi --target aarch64-linux-android
if ($LASTEXITCODE -ne 0) { throw "cargo android build failed" }
Pop-Location

New-Item -ItemType Directory -Force -Path "d:\soundgig\android\app\src\main\jniLibs\arm64-v8a" | Out-Null
Copy-Item "d:\soundgig\target\aarch64-linux-android\release\libsoundgig_ffi.so" "d:\soundgig\android\app\src\main\jniLibs\arm64-v8a\libsoundgig_ffi.so" -Force

Write-Host "3/4 Syncing .sgig banks..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path "d:\soundgig\android\app\src\main\assets\banks" | Out-Null
if ((Get-ChildItem "d:\soundgig\android\app\src\main\assets\banks" -Filter *.sgig -ErrorAction SilentlyContinue).Count -lt 342) {
    Copy-Item "d:\soundgig\assets\banks\*.sgig" "d:\soundgig\android\app\src\main\assets\banks\" -Force
}

Write-Host "4/4 Building Signed Release APK..." -ForegroundColor Cyan
Push-Location "d:\soundgig\android"
.\gradlew.bat assembleRelease
if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease failed" }
Pop-Location

New-Item -ItemType Directory -Force -Path "d:\soundgig\dist-apk" | Out-Null
Copy-Item "d:\soundgig\android\app\build\outputs\apk\release\app-release.apk" "d:\soundgig\dist-apk\SoundGig-Studio-release.apk" -Force
Write-Host "Done! Release APK ready at: d:\soundgig\dist-apk\SoundGig-Studio-release.apk" -ForegroundColor Green
