# Builds the Nexuzy Booking release archives without PHP.
# Mirrors booking-website/tools/build-release.php: same exclusions, same
# staging cleanup, same wrapper folders, forward-slash entry names, then a
# verification pass (no backslashes, required files present, extract probe).

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Join-Path $PSScriptRoot '..\booking-website'
$root = (Resolve-Path $root).Path
# The version comes from version.json, so a release is bumped in one place.
$version = '1.2.2'
$manifestPath = Join-Path $root 'version.json'
if (Test-Path $manifestPath) {
  try {
    $manifestVersion = (Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json).version
    if ($manifestVersion) { $version = ([string]$manifestVersion).Trim().TrimStart('v', 'V') }
  } catch {
    Write-Output '  version.json could not be read; using the built-in version.'
  }
}
$channel = 'stable'
$output = Join-Path $root 'releases'

$commit = (& git -C $root rev-parse HEAD 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $commit) { $commit = 'dev' }
$commit = ($commit | Out-String).Trim()
if ($commit -notmatch '^[0-9a-fA-F]{7,40}$') { $commit = 'dev' }

$excluded = @('.git', 'node_modules', 'releases', 'dist', '.idea', '.vscode', 'tests')

$required = @(
  'resources/views/home/index.php',
  'resources/views/admin/login.php',
  'resources/views/errors/404.php',
  'resources/views/errors/500.php',
  'resources/views/errors/maintenance.php',
  'resources/views/layouts/public.php',
  'resources/views/layouts/admin.php',
  'resources/views/layouts/blank.php',
  'resources/views/admin/updates/index.php',
  'resources/views/admin/updates/history.php',
  'resources/views/admin/updates/release-notes.php',
  'app/bootstrap.php',
  'app/Core/View.php',
  'app/Core/Config.php',
  'app/Core/Version.php',
  'app/Services/MigrationRunner.php',
  'app/Services/UpdateService.php',
  'app/Services/UpdatePackage.php',
  'app/Services/GitHubClient.php',
  'app/Controllers/Admin/UpdateController.php',
  'cron/check-updates.php',
  'config/config.sample.php',
  'database/migrations/0001_initial.sql',
  'database/migrations/0003_software_updates.sql',
  'installer/index.php',
  'public/index.php',
  'public/install/index.php',
  'routes/web.php',
  'routes/admin.php',
  'version.json'
)

function Get-RelativeFiles {
  param([string]$Base, [string[]]$Skip)
  $results = New-Object System.Collections.Generic.List[string]
  $stack = New-Object System.Collections.Generic.Stack[string]
  $stack.Push($Base)
  while ($stack.Count -gt 0) {
    $dir = $stack.Pop()
    foreach ($entry in [System.IO.Directory]::GetFileSystemEntries($dir)) {
      $name = [System.IO.Path]::GetFileName($entry)
      $isDir = [System.IO.Directory]::Exists($entry)
      if ($isDir) {
        if ($Skip -contains $name) { continue }
        $stack.Push($entry)
      } else {
        $rel = $entry.Substring($Base.Length + 1).Replace('\', '/')
        $results.Add($rel)
      }
    }
  }
  $results.Sort([StringComparer]::Ordinal)
  return ,$results
}

function Copy-Tree {
  param([string]$Source, [string]$Destination, [string[]]$Skip)
  if (-not (Test-Path $Destination)) { New-Item -ItemType Directory -Path $Destination -Force | Out-Null }
  foreach ($rel in (Get-RelativeFiles -Base $Source -Skip $Skip)) {
    $target = Join-Path $Destination ($rel.Replace('/', '\'))
    $parent = [System.IO.Path]::GetDirectoryName($target)
    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Copy-Item -LiteralPath (Join-Path $Source ($rel.Replace('/', '\'))) -Destination $target -Force
  }
}

function Prepare-Stage {
  param([string]$Destination)
  Copy-Tree -Source $root -Destination $Destination -Skip $excluded

  foreach ($sensitive in @('config/config.php', 'storage/installed.lock', 'storage/maintenance.lock')) {
    $path = Join-Path $Destination $sensitive
    if (Test-Path $path) { Remove-Item -LiteralPath $path -Force }
  }
  $logs = Join-Path $Destination 'storage\logs'
  if (Test-Path $logs) { Get-ChildItem -Path $logs -Filter '*.log' -File -Force | Remove-Item -Force -ErrorAction SilentlyContinue }
  $updates = Join-Path $Destination 'storage\updates'
  if (Test-Path $updates) { Get-ChildItem -Path $updates -File -Force | Remove-Item -Force -ErrorAction SilentlyContinue }

  foreach ($folder in @('logs', 'cache', 'backups', 'private', 'sessions', 'uploads', 'updates')) {
    $path = Join-Path $Destination ('storage\' + $folder)
    if (-not (Test-Path $path)) { New-Item -ItemType Directory -Path $path -Force | Out-Null }
    Get-ChildItem -Path $path -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    $gitignore = Join-Path $path '.gitignore'
    [System.IO.File]::WriteAllText($gitignore, "*`n!.gitignore`n", (New-Object System.Text.UTF8Encoding($false)))
  }

  $uploads = Join-Path $Destination 'public\uploads'
  if (-not (Test-Path $uploads)) { New-Item -ItemType Directory -Path $uploads -Force | Out-Null }
  Get-ChildItem -Path $uploads -Force | Where-Object { $_.Name -ne '.htaccess' } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

  foreach ($pair in @(@('docs/INSTALLATION.md', 'INSTALLATION.md'), @('docs/API_DOCUMENTATION.md', 'API_DOCUMENTATION.md'))) {
    $from = Join-Path $Destination ($pair[0].Replace('/', '\'))
    $to = Join-Path $Destination $pair[1]
    if (Test-Path $from) { Copy-Item -LiteralPath $from -Destination $to -Force }
  }

  $manifest = [ordered]@{
    product     = 'Nexuzy Booking'
    version     = $version
    channel     = $channel
    commit      = $commit
    minimum_php = '8.2'
    repository  = 'david0154/nexuzy-booking'
    built_at    = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ssK")
  }
  $json = ($manifest | ConvertTo-Json) + "`n"
  [System.IO.File]::WriteAllText((Join-Path $Destination 'version.json'), $json, (New-Object System.Text.UTF8Encoding($false)))
}

function New-ReleaseZip {
  param([string]$Stage, [string]$ZipPath, [string]$Prefix)
  if (Test-Path $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
  $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($rel in (Get-RelativeFiles -Base $Stage -Skip @())) {
      $source = Join-Path $Stage ($rel.Replace('/', '\'))
      $entry = $Prefix + '/' + $rel
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $source, $entry, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
  } finally {
    $zip.Dispose()
  }
}

function Test-ReleaseZip {
  param([string]$ZipPath, [string]$Prefix)
  $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
  try {
    if ($zip.Entries.Count -eq 0) { throw "Archive is empty: $ZipPath" }
    $names = @{}
    foreach ($entry in $zip.Entries) {
      if ($entry.FullName.Contains('\')) { throw "Archive uses backslash entry separators: $($entry.FullName)" }
      $names[$entry.FullName] = $true
    }
    foreach ($rel in $required) {
      $key = $Prefix + '/' + $rel
      if (-not $names.ContainsKey($key)) { throw "Archive is missing required entry: $key" }
    }
  } finally {
    $zip.Dispose()
  }
}

$staging = Join-Path $env:TEMP ('nxb-build-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$stage = Join-Path $staging 'Nexuzy-Booking'
$sourceStageName = 'Nexuzy-Booking-' + $version + '-source'
$sourceStage = Join-Path $staging $sourceStageName

try {
  Write-Output ("Packaging Nexuzy Booking {0} ({1}, commit {2})" -f $version, $channel, $commit.Substring(0, [Math]::Min(12, $commit.Length)))
  Prepare-Stage -Destination $stage
  Prepare-Stage -Destination $sourceStage

  foreach ($rel in $required) {
    if (-not (Test-Path (Join-Path $stage ($rel.Replace('/', '\'))))) { throw "Required file is missing from the package: $rel" }
  }
  foreach ($dir in @('app', 'config', 'database', 'installer', 'public', 'resources', 'resources/views', 'routes', 'storage', 'vendor', 'cron')) {
    if (-not (Test-Path (Join-Path $stage ($dir.Replace('/', '\'))))) { throw "Required directory is missing: $dir" }
  }
  if (Test-Path (Join-Path $stage 'config\config.php')) { throw 'A live config/config.php must never be shipped.' }

  $cpanelZip = Join-Path $output ('Nexuzy-Booking-v' + $version + '-cpanel.zip')
  $sourceZip = Join-Path $output ('Nexuzy-Booking-v' + $version + '-source.zip')

  New-ReleaseZip -Stage $stage -ZipPath $cpanelZip -Prefix 'Nexuzy-Booking'
  New-ReleaseZip -Stage $sourceStage -ZipPath $sourceZip -Prefix $sourceStageName

  Test-ReleaseZip -ZipPath $cpanelZip -Prefix 'Nexuzy-Booking'
  Test-ReleaseZip -ZipPath $sourceZip -Prefix $sourceStageName

  $probe = Join-Path $staging 'verify'
  [System.IO.Compression.ZipFile]::ExtractToDirectory($cpanelZip, $probe)
  foreach ($rel in $required) {
    if (-not (Test-Path (Join-Path $probe ('Nexuzy-Booking\' + $rel.Replace('/', '\'))))) { throw "Extracted archive cannot resolve: $rel" }
  }

  $cpanelHash = (Get-FileHash -LiteralPath $cpanelZip -Algorithm SHA256).Hash.ToLower()
  $sourceHash = (Get-FileHash -LiteralPath $sourceZip -Algorithm SHA256).Hash.ToLower()
  $sums = $cpanelHash + '  ' + [System.IO.Path]::GetFileName($cpanelZip) + "`n" +
          $sourceHash + '  ' + [System.IO.Path]::GetFileName($sourceZip) + "`n"
  [System.IO.File]::WriteAllText((Join-Path $output 'SHA256SUMS.txt'), $sums, (New-Object System.Text.UTF8Encoding($false)))

  $cpanelMb = [Math]::Round((Get-Item -LiteralPath $cpanelZip).Length / 1MB, 2)
  $sourceMb = [Math]::Round((Get-Item -LiteralPath $sourceZip).Length / 1MB, 2)
  Write-Output ("  {0}  {1} MB  {2}" -f [System.IO.Path]::GetFileName($cpanelZip), $cpanelMb, $cpanelHash)
  Write-Output ("  {0}  {1} MB  {2}" -f [System.IO.Path]::GetFileName($sourceZip), $sourceMb, $sourceHash)
  Write-Output '  SHA256SUMS.txt'
} finally {
  if (Test-Path $staging) { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue }
}
