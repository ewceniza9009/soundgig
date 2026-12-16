# 1-Click Windows Studio Build for SoundGig Studio (Preflight Gate + Vite UI + Tauri v2 + NSIS + Portable)
param(
    [switch]$SkipPreflight
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

Write-Host "=== 1. Building Studio Frontend (Vite) ===" -ForegroundColor Cyan
Push-Location (Join-Path $root "studio")
if (-not $SkipPreflight) {
    npm run lint
    if ($LASTEXITCODE -ne 0) { throw "Frontend Biome lint failed!" }
    npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw "Frontend TypeScript typecheck failed!" }
    npm test
    if ($LASTEXITCODE -ne 0) { throw "Frontend Vitest suite failed!" }
    npm audit --audit-level=high
    if ($LASTEXITCODE -ne 0) { throw "Frontend npm audit (high) failed!" }
}
npm run build
if ($LASTEXITCODE -ne 0) { throw "Vite build failed!" }
Pop-Location

if (-not $SkipPreflight) {
    Write-Host "=== 1b. Preflight Gate (cargo fmt + clippy -D warnings + workspace tests) ===" -ForegroundColor Cyan
    Push-Location $root
    cargo fmt --all -- --check
    if ($LASTEXITCODE -ne 0) { throw "cargo fmt --all -- --check failed! Run 'cargo fmt --all' first." }
    cargo clippy --locked --workspace --all-targets -- -D warnings
    if ($LASTEXITCODE -ne 0) { throw "cargo clippy (-D warnings) failed!" }
    cargo test --locked --workspace --jobs 2
    if ($LASTEXITCODE -ne 0) { throw "cargo test --locked --workspace failed!" }
    cargo test --locked -p soundgig-host --all-features --jobs 2
    if ($LASTEXITCODE -ne 0) { throw "cargo test --locked -p soundgig-host --all-features failed!" }
    Pop-Location
}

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
