# 1-Click Windows Studio Build for SoundGig Studio (Vite UI + Tauri v2 + NSIS + Portable)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

Write-Host "=== 1. Building Studio Frontend (Vite) ===" -ForegroundColor Cyan
Push-Location (Join-Path $root "studio")
npm run build
if ($LASTEXITCODE -ne 0) { throw "Vite build failed!" }
Pop-Location

Write-Host "=== 2. Building SoundGig Studio (Tauri v2 + NSIS) ===" -ForegroundColor Cyan
Push-Location (Join-Path $root "crates\soundgig-tauri")
cargo tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) { throw "Tauri NSIS build failed!" }
Pop-Location

Write-Host "=== 3. Staging Portable Windows Studio ===" -ForegroundColor Cyan
$dist = Join-Path $root "dist-windows\SoundGig"
New-Item -ItemType Directory -Force -Path (Join-Path $dist "assets\banks") | Out-Null
Copy-Item (Join-Path $root "target\release\soundgig-tauri.exe") (Join-Path $dist "SoundGig.exe") -Force
Copy-Item (Join-Path $root "README.md") (Join-Path $dist "README.md") -Force
Copy-Item (Join-Path $root "assets\banks\*.sgig") (Join-Path $dist "assets\banks\") -Force

Write-Host "Done! Windows Studio build ready at: $dist" -ForegroundColor Green
