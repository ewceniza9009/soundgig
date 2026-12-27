<#
.SYNOPSIS
  Packages SoundGig Studio .sgig soundbanks into categorized .zip packs and generates manifest.json
  for the Phase B Thin Installer & In-App Soundbank Downloader (hosted on GitHub Releases soundbanks-v1).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\pack-soundbanks.ps1
  powershell -ExecutionPolicy Bypass -File .\scripts\pack-soundbanks.ps1 -Publish
#>
param(
    [string]$Tag = "soundbanks-v1",
    [string]$Repo = "ewceniza9009/soundgig",
    [switch]$Publish
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$banksDir = Join-Path $root "assets\banks"
$outDir = Join-Path $root "dist-soundbanks"

if (-not (Test-Path $banksDir)) {
    throw "Missing banks directory: $banksDir"
}

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
Get-ChildItem $outDir -File -ErrorAction SilentlyContinue | Remove-Item -Force

$allFiles = Get-ChildItem -Path $banksDir -Filter "*.sgig" | Sort-Object Name
if ($allFiles.Count -eq 0) {
    throw "No .sgig files found in $banksDir"
}

function Get-PackId([string]$baseName) {
    $n = $baseName.ToLowerInvariant()
    if ($n -match "piano|ep|rhodes|wurli|clav|organ|harpsi|celesta|dx7|tine|bell|marimba|vibra|xylo|kalimba") {
        return "core-keys"
    }
    if ($n -match "drum|perc|kit|sfx|crowd|dj_|scifi|groove|kick|snare|hat|cymbal|timpani|tom|clap") {
        return "drums-sfx"
    }
    if ($n -match "guitar|bass|sax|flute|trumpet|horn|brass|clarinet|oboe|violin|cello|harp|sitar|banjo|ukulele|mandolin|harmonica|accordion") {
        return "guitars-winds-strings"
    }
    return "synths-pads"
}

$packMeta = [ordered]@{
    "core-keys" = @{
        label = "Core Keys & EPs"
        description = "Grand Pianos, DX7 & Vintage Electric Pianos, Organs, Clavs & Mallets"
    }
    "synths-pads" = @{
        label = "Synths, Leads & Pads"
        description = "Triton/M1/EOS Leads, Lush Pads, Choirs, Brass & Atmospheric Textures"
    }
    "guitars-winds-strings" = @{
        label = "Guitars, Bass, Winds & Strings"
        description = "Acoustic/Electric Guitars, Basses, Saxophones, Brass, Strings & World"
    }
    "drums-sfx" = @{
        label = "Drums, Grooves & Stage SFX"
        description = "MPC Drum Kits, Percussion, Concert Crowd & DJ/Sci-Fi Stage SFX"
    }
}

$groups = @{}
foreach ($k in $packMeta.Keys) { $groups[$k] = New-Object System.Collections.ArrayList }
foreach ($f in $allFiles) {
    $packKey = Get-PackId $f.BaseName
    [void]$groups[$packKey].Add($f)
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$baseUrl = "https://github.com/$Repo/releases/download/$Tag"
$manifestPacks = @()

foreach ($packId in $packMeta.Keys) {
    $files = $groups[$packId]
    if ($files.Count -eq 0) { continue }
    $zipName = "soundgig-pack-$packId.zip"
    $zipPath = Join-Path $outDir $zipName
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

    Write-Host ("Packing {0} ({1} banks)..." -f $zipName, $files.Count) -ForegroundColor Cyan
    $archive = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($f in $files) {
            # Store level (NoCompression) because .sgig files are already compressed; makes extraction instant on Android
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, $f.FullName, $f.Name, [System.IO.Compression.CompressionLevel]::NoCompression
            ) | Out-Null
        }
    } finally {
        $archive.Dispose()
    }

    $zipInfo = Get-Item $zipPath
    $sha256 = (Get-FileHash -Algorithm SHA256 -Path $zipPath).Hash.ToLowerInvariant()
    $manifestPacks += [ordered]@{
        id = $packId
        label = $packMeta[$packId].label
        description = $packMeta[$packId].description
        filename = $zipName
        url = "$baseUrl/$zipName"
        sizeBytes = [int64]$zipInfo.Length
        bankCount = $files.Count
        sha256 = $sha256
    }
    Write-Host ("  -> {0} ({1:N1} MB, sha256={2}...)" -f $zipName, ($zipInfo.Length / 1MB), $sha256.Substring(0, 12)) -ForegroundColor Green
}

$manifest = [ordered]@{
    schema = "soundgig-soundbanks-manifest-v1"
    tag = $Tag
    generatedAt = (Get-Date).ToUniversalTime().ToString("o")
    totalBanks = $allFiles.Count
    packs = $manifestPacks
}

$manifestPath = Join-Path $outDir "manifest.json"
[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
Write-Host "Manifest written: $manifestPath" -ForegroundColor Green

if ($Publish) {
    Write-Host "Publishing $Tag to GitHub Releases ($Repo)..." -ForegroundColor Yellow
    $uploadFiles = @($manifestPath) + ($manifestPacks | ForEach-Object { Join-Path $outDir $_.filename })
    gh release create $Tag --title "SoundGig Studio Soundbanks ($Tag)" --notes "Categorized lossless .sgig soundbank packs for SoundGig Studio Thin Installer." $uploadFiles
    if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
}
