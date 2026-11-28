# 1-Click Windows Portable Build for SoundGig
$ErrorActionPreference = "Stop"
Write-Host "Building soundgig-desktop (release)..." -ForegroundColor Cyan
cargo build --release -p soundgig-desktop

$dist = "d:\soundgig\dist-windows\SoundGig"
New-Item -ItemType Directory -Force -Path "$dist\assets\banks" | Out-Null
Copy-Item "d:\soundgig\target\release\soundgig-desktop.exe" "$dist\SoundGig.exe" -Force
Copy-Item "d:\soundgig\assets\banks\*.sgig" "$dist\assets\banks\" -Force

Write-Host "Done! Portable Windows build ready at: $dist" -ForegroundColor Green
