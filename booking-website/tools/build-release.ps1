# Nexuzy Booking — release packager (Windows / PowerShell).
#
# Produces, in <this repository>\releases (booking-website\releases):
#   Nexuzy-Booking-v1.0.0-cpanel.zip   drop-in package for cPanel hosting
#   Nexuzy-Booking-v1.0.0-source.zip   complete source archive
#   SHA256SUMS.txt                     checksums for both archives
#
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-release.ps1
#
# IMPORTANT — ZIP entry separators
# --------------------------------
# ZIP archives must use FORWARD SLASHES in entry names (PKWARE APPNOTE 4.4.17.1).
# Windows PowerShell's Compress-Archive writes backslashes, which Linux unzip
# and cPanel's File Manager extractor treat as part of the *filename* instead of
# a directory separator. The result is a flat archive with no app/, resources/
# or config/ directories, and the site then fails at runtime with
# "View not found" because resources/views/ was never created.
#
# This script therefore builds both archives entry by entry with
# System.IO.Compression and verifies, after writing, that:
#   * no entry name contains a backslash,
#   * every required deployment path is present,
#   * the archive really extracts to nested directories.

param(
    [string]$Version = '',
    [string]$Channel = 'stable',
    [string]$Commit = ''
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem | Out-Null

if ([string]::IsNullOrWhiteSpace($Version)) {
    $manifest = Get-Content -Raw (Join-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)) 'version.json') | ConvertFrom-Json
    $Version = [string]$manifest.version
    if ([string]::IsNullOrWhiteSpace($Version)) { $Version = '1.1.0' }
}

$version = $Version.TrimStart('v', 'V')
$channel = if ($Channel -eq 'latest') { 'latest' } else { 'stable' }
$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

# The packaged commit is recorded in version.json so the updater can compare it
# with GitHub. Falls back to 'dev' outside a git checkout.
$gitCommit = $Commit.Trim()
if ($gitCommit -eq '') {
    $gitCommit = (& git -C $projectRoot rev-parse HEAD 2>$null)
    if ($LASTEXITCODE -ne 0 -or -not $gitCommit) { $gitCommit = 'dev' }
    $gitCommit = ([string]$gitCommit).Trim()
}
If ($gitCommit -notmatch '^[0-9a-fA-F]{7,40}$') { $gitCommit = 'dev' }

Write-Host "Commit: $gitCommit" -ForegroundColor DarkGray
$source = $projectRoot
# Nexuzy Booking is its own repository: its releases stay inside it and are
# never mixed with Nexuzy PMS artefacts.
$output = Join-Path $projectRoot 'releases'
$staging = Join-Path $env:TEMP ("nxb-release-" + [guid]::NewGuid().ToString('N').Substring(0, 8))

# Paths (relative to the archive's top-level folder) that must always ship.
$requiredViews = @(
    'resources/views/home/index.php',
    'resources/views/admin/login.php',
    'resources/views/errors/404.php',
    'resources/views/errors/500.php',
    'resources/views/errors/maintenance.php',
    'resources/views/layouts/public.php',
    'resources/views/layouts/admin.php',
    'resources/views/layouts/blank.php'
)

$requiredFiles = @(
    'app/bootstrap.php',
    'app/Core/View.php',
    'app/Core/Config.php',
    'app/Services/MigrationRunner.php',
    'config/config.sample.php',
    'database/migrations/0001_initial.sql',
    'installer/index.php',
    'public/index.php',
    'public/install/index.php',
    'routes/web.php',
    'routes/admin.php'
) + $requiredViews

Write-Host "Packaging Nexuzy Booking $version" -ForegroundColor Cyan
Write-Host "  source : $source"
Write-Host "  output : $output"

New-Item -ItemType Directory -Path $output -Force | Out-Null
New-Item -ItemType Directory -Path $staging -Force | Out-Null

function Copy-Project([string]$destination) {
    # /E copies subdirectories, /XD and /XF prune runtime state and VCS metadata.
    robocopy $source $destination /E /NFL /NDL /NJH /NJS /NP `
        /XD '.git' 'node_modules' 'releases' 'dist' '.idea' '.vscode' 'tests' `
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

    # The installer ships on purpose: it is required for a first install. It
    # self-locks once storage/installed.lock exists.

    # Top-level documentation required by the release notes.
    Copy-Item (Join-Path $destination 'docs\INSTALLATION.md') (Join-Path $destination 'INSTALLATION.md') -Force
    Copy-Item (Join-Path $destination 'docs\API_DOCUMENTATION.md') (Join-Path $destination 'API_DOCUMENTATION.md') -Force

    # Record the exact build in the manifest the updater reads.
    $manifest = [ordered]@{
        product      = 'Nexuzy Booking'
        version      = $version
        channel      = $channel
        commit       = $gitCommit
        minimum_php  = '8.2'
        repository   = 'david0154/nexuzy-booking'
        built_at     = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    } | ConvertTo-Json
    Set-Content -Path (Join-Path $destination 'version.json') -Value $manifest -NoNewline

    # Every required path must exist before the archive is written.
    foreach ($file in $requiredFiles) {
        $path = Join-Path $destination ($file -replace '/', '\')
        if (-not (Test-Path $path)) {
            throw ("Required file is missing from the package: " + $file)
        }
    }
    foreach ($dir in @('app', 'config', 'database', 'installer', 'public', 'resources', 'resources\views', 'routes', 'storage', 'vendor', 'cron')) {
        if (-not (Test-Path (Join-Path $destination $dir))) {
            throw ("Required directory is missing from the package: " + $dir)
        }
    }
    if (Test-Path (Join-Path $destination 'config\config.php')) {
        throw 'A live config/config.php must never be shipped.'
    }
    if (Test-Path (Join-Path $destination 'storage\installed.lock')) {
        throw 'An installation lock must never be shipped.'
    }
}

# Build a ZIP with forward-slash entry names and no directory entries (the
# extractor creates parent directories from the file paths). Every entry is
# prefixed with the archive's single top-level folder.
function New-LinuxSafeZip([string]$sourceDir, [string]$zipPath, [string]$entryPrefix) {
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    # Get-Item gives the long path; Resolve-Path can return an 8.3 short name
    # (MANOJK~1) that does not match Get-ChildItem's FullName, which breaks any
    # length-based relative path calculation.
    $base = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $sourceDir).FullName).TrimEnd('\', '/')
    $baseWithSep = $base + [System.IO.Path]::DirectorySeparatorChar
    $archive = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
    try {
        $files = Get-ChildItem -LiteralPath $base -Recurse -File -Force
        foreach ($file in $files) {
            $full = [System.IO.Path]::GetFullPath($file.FullName)
            if (-not $full.StartsWith($baseWithSep, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "File is outside the staging folder: $full"
            }
            $relative = $full.Substring($baseWithSep.Length)
            $entryName = $relative -replace '\\', '/'
            if ($entryPrefix) { $entryName = "$entryPrefix/$entryName" }
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, $file.FullName, $entryName,
                [System.IO.Compression.CompressionLevel]::Optimal)
        }
    } finally {
        $archive.Dispose()
    }
}

# Verify the written archive: separators, required entries, real extraction.
function Assert-LinuxSafeZip([string]$zipPath, [string]$topFolder) {
    $archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        $names = @($archive.Entries | ForEach-Object { $_.FullName })

        $backslashed = @($names | Where-Object { $_.Contains('\') })
        if ($backslashed.Count -gt 0) {
            throw ("ZIP contains " + $backslashed.Count + " entry names with backslash separators; Linux will not create directories. First: " + $backslashed[0])
        }
        if ($names.Count -eq 0) { throw "ZIP is empty: $zipPath" }

        foreach ($file in $requiredFiles) {
            $expected = "$topFolder/$file"
            if ($names -notcontains $expected) {
                throw ("ZIP is missing required entry: " + $expected)
            }
        }
    } finally {
        $archive.Dispose()
    }

    # A real extraction must produce nested directories, not flat files.
    $probe = Join-Path $env:TEMP ("nxb-verify-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    try {
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $probe)
        $probeRoot = Join-Path $probe $topFolder
        foreach ($file in $requiredFiles) {
            $path = Join-Path $probeRoot ($file -replace '/', '\')
            if (-not (Test-Path $path -PathType Leaf)) {
                throw ("Extracted archive cannot resolve: " + $file)
            }
        }
        $flatJunk = Get-ChildItem $probe -File -Force
        if ($flatJunk.Count -gt 0) {
            throw ("Archive extracts files into the root instead of a folder: " + $flatJunk[0].Name)
        }
    } finally {
        if (Test-Path $probe) { Remove-Item $probe -Recurse -Force }
    }
}

$cpanelStage = Join-Path $staging 'Nexuzy-Booking'
$sourceStageName = "Nexuzy-Booking-$version-source"
$sourceStage = Join-Path $staging $sourceStageName

Write-Host 'Collecting files...' -ForegroundColor Cyan
Copy-Project $cpanelStage
Copy-Project $sourceStage
Copy-Item (Join-Path $projectRoot 'tools\build-release.ps1') (Join-Path $sourceStage 'tools\build-release.ps1') -Force

$cpanelZip = Join-Path $output "Nexuzy-Booking-v$version-cpanel.zip"
$sourceZip = Join-Path $output "Nexuzy-Booking-v$version-source.zip"
Remove-Item $cpanelZip, $sourceZip -Force -ErrorAction SilentlyContinue

Write-Host 'Compressing (forward-slash entries)...' -ForegroundColor Cyan
New-LinuxSafeZip $cpanelStage $cpanelZip 'Nexuzy-Booking'
New-LinuxSafeZip $sourceStage $sourceZip $sourceStageName

Write-Host 'Verifying archives extract to real directories...' -ForegroundColor Cyan
Assert-LinuxSafeZip $cpanelZip 'Nexuzy-Booking'
Assert-LinuxSafeZip $sourceZip $sourceStageName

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
