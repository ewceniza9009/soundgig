param(
    [Parameter(Mandatory = $true)]
    [string]$Version
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
    throw "Version must be semver-like, e.g. 2.3.3 or 2.3.3-rc.1"
}

$base = $Version.Split('-')[0]
$parts = $base.Split('.')
if ($parts.Count -ne 3) { throw "Version must have major.minor.patch" }
$major = [int]$parts[0]
$minor = [int]$parts[1]
$patch = [int]$parts[2]
$versionCode = ($major * 10000) + ($minor * 100) + $patch

function Replace-InFile([string]$Path, [string]$Pattern, [string]$Replacement) {
    $full = Join-Path $root $Path
    if (-not (Test-Path $full)) { throw "Missing file: $Path" }
    $text = Get-Content -Raw -Path $full
    $new = [regex]::Replace($text, $Pattern, $Replacement, [System.Text.RegularExpressions.RegexOptions]::Multiline)
    if ($new -eq $text) { throw "No change made in ${Path}; pattern not found: $Pattern" }
    [System.IO.File]::WriteAllText($full, $new, [System.Text.UTF8Encoding]::new($false))
    Write-Host "updated $Path"
}

Replace-InFile 'Cargo.toml' '(?m)^version = "\d+\.\d+\.\d+"' "version = `"$base`""
Replace-InFile 'studio/package.json' '(?m)^  "version": "\d+\.\d+\.\d+",' "  `"version`": `"$base`","
Replace-InFile 'studio/src/version.js' '(?m)^export const APP_VERSION = "\d+\.\d+\.\d+";' "export const APP_VERSION = `"$base`";"
Replace-InFile 'crates/soundgig-tauri/tauri.conf.json' '(?m)^  "version": "\d+\.\d+\.\d+",' "  `"version`": `"$base`","
Replace-InFile 'android/app/build.gradle.kts' '(?m)^        versionCode = \d+' "        versionCode = $versionCode"
Replace-InFile 'android/app/build.gradle.kts' '(?m)^        versionName = "\d+\.\d+\.\d+"' "        versionName = `"$base`""

# README download/version links and heading. Keep this conservative; release notes content is manual.
$readme = Join-Path $root 'README.md'
$text = Get-Content -Raw -Path $readme
$text = $text -replace 'Version-v\d+\.\d+\.\d+-blue', "Version-v$base-blue"
$text = $text -replace '/releases/tag/v\d+\.\d+\.\d+', "/releases/tag/v$base"
$text = $text -replace '## 🚀 Official Production Downloads \(`v\d+\.\d+\.\d+`\)', "## 🚀 Official Production Downloads (``v$base``)"
$text = $text -replace '## 🆕 What''s New in `v\d+\.\d+\.\d+`', "## 🆕 What's New in ``v$base``"
[System.IO.File]::WriteAllText($readme, $text, [System.Text.UTF8Encoding]::new($false))
Write-Host "updated README.md"

Write-Host "Version bump complete: $base (android versionCode $versionCode)"
Write-Host "Next: update Cargo.lock (cargo update -p soundgig-tauri -p soundgig-core -p soundgig-ffi -p soundgig-host -p soundgig-desktop -p soundgig-packer --offline if possible, or cargo check), update studio/package-lock.json (npm version --no-git-tag-version), refresh release notes/checksums as needed."