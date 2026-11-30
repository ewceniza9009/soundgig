param(
    [switch]$KeepLatest,
    [switch]$All,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root "dist-release"

if (-not (Test-Path $dist)) {
    Write-Host "dist-release not found: $dist"
    exit 0
}

$files = Get-ChildItem -Path $dist -File -ErrorAction SilentlyContinue
if (-not $files) {
    Write-Host "dist-release is already empty."
    exit 0
}

# Known temporary/junk patterns produced during local signing/packaging
$junkPatterns = @(
    "app-release-*-aligned.apk",
    "*.apk.idsig",
    "*.idsig"
)

function Should-RemoveJunk([string]$name) {
    foreach ($pat in $junkPatterns) {
        if ($name -like $pat) { return $true }
    }
    return $false
}

$toRemove = @()

if ($All) {
    $toRemove = $files
} else {
    # Default to KeepLatest behavior when no mode specified
    $KeepLatest = $true

    # Extract release version from names like v2.3.3 or v2.3.3-rc.1.
    # Avoid treating build-log suffixes like "2.3.3-retry.log" as a newer prerelease.
    $versioned = foreach ($f in $files) {
        if ($f.Name -match '(?<!\d)(\d+\.\d+\.\d+)(?:-(rc|beta|alpha|preview)(?:[.-]?([0-9A-Za-z]+))?)?(?![0-9A-Za-z])') {
            $v = $Matches[1]
            if ($Matches[2]) {
                $tag = $Matches[2]
                $n = if ($Matches[3]) { $Matches[3] } else { "0" }
                $v = "$v-$tag.$n"
            }
            [pscustomobject]@{ File = $f; Version = $v }
        }
    }

    $latest = $null
    if ($versioned) {
        $latest = $versioned | Sort-Object {
            $base = $_.Version.Split('-')[0]
            $p = $base.Split('.')
            ([int]$p[0] * 10000) + ([int]$p[1] * 100) + ([int]$p[2])
        }, { $_.Version } -Descending | Select-Object -First 1 -ExpandProperty Version
    }

    foreach ($f in $files) {
        $name = $f.Name
        if (Should-RemoveJunk $name) {
            $toRemove += $f
            continue
        }
        if (-not $KeepLatest -or -not $latest) { continue }

        $hasVersion = $name -match '(?<!\d)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)'
        if ($hasVersion) {
            $v = $Matches[1]
            if ($v -ne $latest) { $toRemove += $f }
        }
    }

    if ($latest) {
        Write-Host "Keeping latest version artifacts: $latest"
    } else {
        Write-Host "No versioned artifacts detected; only junk patterns will be removed."
    }
}

$toRemove = $toRemove | Sort-Object FullName -Unique

if (-not $toRemove) {
    Write-Host "Nothing to remove."
    exit 0
}

$totalBytes = ($toRemove | Measure-Object Length -Sum).Sum
$totalMb = [math]::Round(($totalBytes / 1MB), 2)
Write-Host ("Removing {0} file(s), freeing ~{1} MB" -f $toRemove.Count, $totalMb)

foreach ($f in $toRemove) {
    $sizeMb = [math]::Round(($f.Length / 1MB), 2)
    if ($DryRun) {
        Write-Host "[dry-run] $($f.Name) ($sizeMb MB)"
    } else {
        Remove-Item -Force $f.FullName
        Write-Host "removed $($f.Name) ($sizeMb MB)"
    }
}
