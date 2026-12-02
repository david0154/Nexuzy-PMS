# Nexuzy Booking — release packager (Windows / PowerShell).
#
# Produces, in <this repository>\releases (booking-website\releases):
#   Nexuzy-Booking-v1.0.0-cpanel.zip   drop-in package for cPanel hosting
#   Nexuzy-Booking-v1.0.0-source.zip   complete source archive
#   SHA256SUMS.txt                     checksums for both archives
#
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-release.ps1

$ErrorActionPreference = 'Stop'

$version = '1.0.0'
$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$source = $projectRoot
# Nexuzy Booking is its own repository: its releases stay inside it and are
# never mixed with Nexuzy PMS artefacts.
$output = Join-Path $projectRoot 'releases'
$staging = Join-Path $env:TEMP ("nxb-release-" + [guid]::NewGuid().ToString('N').Substring(0, 8))

Write-Host "Packaging Nexuzy Booking $version" -ForegroundColor Cyan
Write-Host "  source : $source"
Write-Host "  output : $output"

New-Item -ItemType Directory -Path $output -Force | Out-Null
New-Item -ItemType Directory -Path $staging -Force | Out-Null

function Copy-Project([string]$destination) {
    # /E copies subdirectories, /XD and /XF prune runtime state and VCS metadata.
    robocopy $source $destination /E /NFL /NDL /NJH /NJS /NP `
        /XD '.git' 'node_modules' 'releases' 'dist' '.idea' '.vscode' `
        /XF 'installed.lock' '*.log' | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with code $LASTEXITCODE" }

    # Only the live configuration file is removed. Never filter on the bare name
    # 'config.php': that would also delete app/Core/Config.php, which the
    # application cannot boot without.
    $liveConfig = Join-Path $destination 'config\config.php'
    if (Test-Path $liveConfig) { Remove-Item $liveConfig -Force }
    if (-not (Test-Path (Join-Path $destination 'app\Core\Config.php'))) {
        throw 'app/Core/Config.php is missing from the package.'
    }

    # Runtime folders must exist but stay empty in a release.
    foreach ($folder in @('logs', 'cache', 'backups', 'private', 'sessions', 'uploads')) {
        $path = Join-Path $destination "storage\$folder"
        New-Item -ItemType Directory -Path $path -Force | Out-Null
        Get-ChildItem $path -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
        Set-Content -Path (Join-Path $path '.gitignore') -Value "*`n!.gitignore`n" -NoNewline
    }
    $publicUploads = Join-Path $destination 'public\uploads'
    New-Item -ItemType Directory -Path $publicUploads -Force | Out-Null
    Get-ChildItem $publicUploads -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne '.htaccess' } | Remove-Item -Recurse -Force

    # Keep the installer out of the cPanel package? No — it is required for a
    # first install. It self-locks and the documentation says to delete it.

    # Top-level documentation required by the release notes.
    Copy-Item (Join-Path $destination 'docs\INSTALLATION.md') (Join-Path $destination 'INSTALLATION.md') -Force
    Copy-Item (Join-Path $destination 'docs\API_DOCUMENTATION.md') (Join-Path $destination 'API_DOCUMENTATION.md') -Force

    if (-not (Test-Path (Join-Path $destination 'config\config.sample.php'))) {
        throw 'config/config.sample.php is missing from the package.'
    }
    if (-not (Test-Path (Join-Path $destination 'database\migrations\0001_initial.sql'))) {
        throw 'database/migrations/0001_initial.sql is missing from the package.'
    }
    if (-not (Test-Path (Join-Path $destination 'app\Services\MigrationRunner.php'))) {
        throw 'MigrationRunner is missing from the package.'
    }

    # Every controller-referenced view must ship with exact casing.
    $requiredViews = @(
        'resources\views\home\index.php',
        'resources\views\admin\login.php',
        'resources\views\errors\404.php',
        'resources\views\errors\500.php',
        'resources\views\errors\maintenance.php',
        'resources\views\layouts\public.php',
        'resources\views\layouts\admin.php',
        'resources\views\layouts\blank.php'
    )
    foreach ($view in $requiredViews) {
        if (-not (Test-Path (Join-Path $destination $view))) {
            throw ("Required view is missing from the package: " + $view)
        }
    }

    # Installer entry points must both ship.
    foreach ($installerFile in @('installer\index.php', 'public\install\index.php')) {
        if (-not (Test-Path (Join-Path $destination $installerFile))) {
            throw ("Installer file is missing from the package: " + $installerFile)
        }
    }
    if (Test-Path (Join-Path $destination 'config\config.php')) {
        throw 'A live config/config.php must never be shipped.'
    }
}

$cpanelStage = Join-Path $staging 'Nexuzy-Booking'
$sourceStage = Join-Path $staging "Nexuzy-Booking-$version-source"

Write-Host 'Collecting files...' -ForegroundColor Cyan
Copy-Project $cpanelStage
Copy-Project $sourceStage
Copy-Item (Join-Path $projectRoot 'tools\build-release.ps1') (Join-Path $sourceStage 'tools\build-release.ps1') -Force

$cpanelZip = Join-Path $output "Nexuzy-Booking-v$version-cpanel.zip"
$sourceZip = Join-Path $output "Nexuzy-Booking-v$version-source.zip"
Remove-Item $cpanelZip, $sourceZip -Force -ErrorAction SilentlyContinue

Write-Host 'Compressing...' -ForegroundColor Cyan
Compress-Archive -Path $cpanelStage -DestinationPath $cpanelZip -CompressionLevel Optimal
Compress-Archive -Path $sourceStage -DestinationPath $sourceZip -CompressionLevel Optimal

function Get-Sha256([string]$path) {
    (Get-FileHash -Path $path -Algorithm SHA256).Hash.ToLower()
}

$cpanelHash = Get-Sha256 $cpanelZip
$sourceHash = Get-Sha256 $sourceZip
$sums = @(
    "$cpanelHash  Nexuzy-Booking-v$version-cpanel.zip",
    "$sourceHash  Nexuzy-Booking-v$version-source.zip"
) -join "`n"
Set-Content -Path (Join-Path $output 'SHA256SUMS.txt') -Value ($sums + "`n") -NoNewline

Remove-Item $staging -Recurse -Force

$cpanelSize = [math]::Round((Get-Item $cpanelZip).Length / 1MB, 2)
$sourceSize = [math]::Round((Get-Item $sourceZip).Length / 1MB, 2)

Write-Host ''
Write-Host 'Release artefacts' -ForegroundColor Green
Write-Host ("  Nexuzy-Booking-v{0}-cpanel.zip  {1} MB  {2}" -f $version, $cpanelSize, $cpanelHash)
Write-Host ("  Nexuzy-Booking-v{0}-source.zip  {1} MB  {2}" -f $version, $sourceSize, $sourceHash)
Write-Host ("  SHA256SUMS.txt                  {0}" -f (Join-Path $output 'SHA256SUMS.txt'))
