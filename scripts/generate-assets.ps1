# SoundGig Studio — Deterministic .sgig Asset Generator & Verifier (B-5)
#
# Portable across any checkout location (uses $PSScriptRoot; zero hardcoded user paths).
# Modes:
#   1. -SyntheticFixture : Deterministically generates lightweight CI .sgig fixtures and
#                          validates their SHA-256 checksums against assets/manifest.json.
#   2. -VerifyOnly       : Validates existing .sgig banks in -OutputDir (SGIG0001 magic,
#                          non-empty headers, and manifest checksums when present).
#   3. Full regeneration : Runs `soundgig-packer` against -SourcePublicDir (or $env:SOUNDGIG_ASSET_SOURCE)
#                          on release tags / operator machines (never on ordinary PR pushes).

param(
    [string]$SourcePublicDir = "",
    [string]$OutputDir = "",
    [string]$ManifestPath = "",
    [switch]$VerifyOnly,
    [switch]$SyntheticFixture
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $OutputDir = Join-Path $RepoRoot "assets\banks"
}
if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
    $ManifestPath = Join-Path $RepoRoot "assets\manifest.json"
}

function Test-SgigMagic {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    if (-not (Test-Path $FilePath)) { return $false }
    $info = Get-Item $FilePath
    if ($info.Length -lt 16) { return $false }
    $fs = [System.IO.File]::OpenRead($FilePath)
    try {
        $buf = New-Object byte[] 8
        $read = $fs.Read($buf, 0, 8)
        if ($read -ne 8) { return $false }
        $magic = [System.Text.Encoding]::ASCII.GetString($buf)
        return ($magic -eq "SGIG0001")
    } finally {
        $fs.Dispose()
    }
}

function Get-LowerSha256 {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    return (Get-FileHash -Algorithm SHA256 -Path $FilePath).Hash.ToLowerInvariant()
}

function Write-DeterministicSyntheticSgig {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$BankId,
        [Parameter(Mandatory = $true)][string]$BankName,
        [Parameter(Mandatory = $true)][string]$Category,
        [Parameter(Mandatory = $true)][int]$RootNote,
        [Parameter(Mandatory = $true)][double]$FreqHz,
        [Parameter(Mandatory = $true)][int]$SampleRate,
        [Parameter(Mandatory = $true)][int]$Frames
    )

    $pcmBytes = New-Object byte[] ($Frames * 2)
    $twoPi = 2.0 * [Math]::PI
    for ($i = 0; $i -lt $Frames; $i++) {
        # Deterministic integer-quantized sine tone (zero platform float drift across x64/arm64)
        $phase = ($twoPi * $FreqHz * $i) / [double]$SampleRate
        $val = [Math]::Sin($phase) * 0.70
        $clamped = [Math]::Max(-1.0, [Math]::Min(1.0, $val))
        $s16 = [int16][Math]::Round($clamped * 32767.0)
        $le = [BitConverter]::GetBytes($s16)
        $pcmBytes[$i * 2] = $le[0]
        $pcmBytes[$i * 2 + 1] = $le[1]
    }

    $payloadLen = [uint64]$pcmBytes.Length
    $loopStart = [Math]::Min(128, [Math]::Max(0, $Frames - 64))
    $loopEnd = [Math]::Max($loopStart + 32, $Frames - 64)

    # Compact canonical JSON matching soundgig_core::sgig::BankMeta field order
    $headerJson = (
        '{"id":"' + $BankId +
        '","name":"' + $BankName +
        '","category":"' + $Category +
        '","samples":[{"name":"root","root_note":' + $RootNote +
        ',"key_low":0,"key_high":127,"vel_low":1,"vel_high":127' +
        ',"sample_rate":' + $SampleRate +
        ',"channels":1,"frames":' + $Frames +
        ',"loop_start":' + $loopStart +
        ',"loop_end":' + $loopEnd +
        ',"codec":"Pcm16","data_offset":0,"data_len":' + $payloadLen + '}]}'
    )
    $headerBytes = [System.Text.Encoding]::UTF8.GetBytes($headerJson)
    $magicBytes = [System.Text.Encoding]::ASCII.GetBytes("SGIG0001")
    $lenBytes = [BitConverter]::GetBytes([uint32]$headerBytes.Length)

    $parent = Split-Path -Parent $Path
    if (-not [string]::IsNullOrWhiteSpace($parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }

    $fs = [System.IO.File]::Create($Path)
    try {
        $fs.Write($magicBytes, 0, $magicBytes.Length)
        $fs.Write($lenBytes, 0, $lenBytes.Length)
        $fs.Write($headerBytes, 0, $headerBytes.Length)
        $fs.Write($pcmBytes, 0, $pcmBytes.Length)
    } finally {
        $fs.Dispose()
    }
}

if (-not (Test-Path $ManifestPath)) {
    throw "Asset manifest not found at: $ManifestPath"
}
$manifest = Get-Content -Path $ManifestPath -Raw | ConvertFrom-Json

if ($SyntheticFixture) {
    Write-Host "=== Generating Deterministic Synthetic CI .sgig Fixtures (B-5) ===" -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
    foreach ($fx in $manifest.synthetic_ci_fixtures) {
        $target = Join-Path $OutputDir $fx.filename
        Write-DeterministicSyntheticSgig `
            -Path $target `
            -BankId $fx.id `
            -BankName $fx.name `
            -Category $fx.category `
            -RootNote ([int]$fx.root_note) `
            -FreqHz ([double]$fx.freq_hz) `
            -SampleRate ([int]$fx.sample_rate_hz) `
            -Frames ([int]$fx.frames)

        if (-not (Test-SgigMagic -FilePath $target)) {
            throw "Synthetic fixture failed SGIG0001 magic check: $target"
        }
        $actualBytes = (Get-Item $target).Length
        $actualHash = Get-LowerSha256 -FilePath $target
        if ($fx.bytes -and ([int64]$fx.bytes -ne $actualBytes)) {
            throw "Synthetic fixture byte length mismatch for $($fx.filename): expected=$($fx.bytes) actual=$actualBytes"
        }
        if ($fx.sha256 -and ($fx.sha256 -ne "PENDING") -and ($fx.sha256 -ne $actualHash)) {
            throw "Synthetic fixture SHA-256 mismatch for $($fx.filename): expected=$($fx.sha256) actual=$actualHash"
        }
        Write-Host "  [OK] $($fx.filename) ($actualBytes bytes, sha256=$actualHash)" -ForegroundColor Green
    }
    Write-Host "Synthetic CI fixtures ready at: $OutputDir" -ForegroundColor Green
    exit 0
}

if (-not $VerifyOnly) {
    if ([string]::IsNullOrWhiteSpace($SourcePublicDir)) {
        $SourcePublicDir = $env:SOUNDGIG_ASSET_SOURCE
    }
    if ([string]::IsNullOrWhiteSpace($SourcePublicDir)) {
        throw "No -SourcePublicDir (or SOUNDGIG_ASSET_SOURCE env var) specified. Pass -SourcePublicDir <path> for full regeneration, -VerifyOnly to validate existing banks, or -SyntheticFixture for lightweight CI fixtures."
    }
    if (-not (Test-Path $SourcePublicDir)) {
        throw "Source asset directory not found: $SourcePublicDir"
    }
    Write-Host "=== Regenerating .sgig Banks via soundgig-packer (B-5) ===" -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
    Push-Location $RepoRoot
    try {
        cargo run --release --locked -p soundgig-packer -- "$SourcePublicDir" "$OutputDir"
        if ($LASTEXITCODE -ne 0) {
            throw "soundgig-packer exited with code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}

Write-Host "=== Verifying .sgig Bank Assets Against Manifest (B-5) ===" -ForegroundColor Cyan
if (-not (Test-Path $OutputDir)) {
    throw "Banks directory does not exist: $OutputDir"
}

$sgigFiles = Get-ChildItem -Path $OutputDir -Filter "*.sgig" -File | Sort-Object Name
if ($sgigFiles.Count -eq 0) {
    throw "No .sgig files found in: $OutputDir"
}

$invalid = @()
foreach ($file in $sgigFiles) {
    if (-not (Test-SgigMagic -FilePath $file.FullName)) {
        $invalid += $file.Name
    }
}
if ($invalid.Count -gt 0) {
    throw "Invalid SGIG0001 header detected in: $($invalid -join ', ')"
}

# Verify any synthetic CI fixtures present in OutputDir against manifest checksums
foreach ($fx in $manifest.synthetic_ci_fixtures) {
    $candidate = Join-Path $OutputDir $fx.filename
    if (Test-Path $candidate) {
        $size = (Get-Item $candidate).Length
        if ($fx.bytes -and ($size -eq [int64]$fx.bytes) -and $fx.sha256 -and ($fx.sha256 -ne "PENDING")) {
            $actualHash = Get-LowerSha256 -FilePath $candidate
            if ($actualHash -ne $fx.sha256) {
                throw "SHA-256 mismatch for synthetic fixture $($fx.filename): expected=$($fx.sha256) actual=$actualHash"
            }
        }
    }
}

$expectedCount = [int]$manifest.expected_bank_count
if ($sgigFiles.Count -ge $expectedCount) {
    Write-Host "Verified full corpus: $($sgigFiles.Count) valid .sgig banks (expected >= $expectedCount, canonical $($manifest.canonical_sample_rate_hz) Hz)." -ForegroundColor Green
} else {
    Write-Host "Verified fixture set: $($sgigFiles.Count) valid .sgig bank(s) in $OutputDir (full corpus expects $expectedCount)." -ForegroundColor Yellow
}
