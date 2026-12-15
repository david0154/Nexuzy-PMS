# Makes the square PNG logos required by an MSIX package from one source image.
param(
  [Parameter(Mandatory = $true)][string]$Source,
  [Parameter(Mandatory = $true)][string]$OutDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
if (-not (Test-Path -LiteralPath $Source)) { throw "Logo image not found: $Source" }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$targets = @(
  @{ Name = 'Square44x44Logo.png'; Size = 44 },
  @{ Name = 'StoreLogo.png'; Size = 50 },
  @{ Name = 'Square150x150Logo.png'; Size = 150 }
)

$sourceImage = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Source).Path)
try {
  foreach ($target in $targets) {
    $size = [int]$target.Size
    $bitmap = New-Object System.Drawing.Bitmap($size, $size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $graphics.Clear([System.Drawing.Color]::Transparent)
      $scale = [Math]::Min($size / $sourceImage.Width, $size / $sourceImage.Height)
      $width = [int][Math]::Round($sourceImage.Width * $scale)
      $height = [int][Math]::Round($sourceImage.Height * $scale)
      $x = [int](($size - $width) / 2)
      $y = [int](($size - $height) / 2)
      $graphics.DrawImage($sourceImage, $x, $y, $width, $height)
      $path = Join-Path $OutDir $target.Name
      $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  }
} finally {
  $sourceImage.Dispose()
}
Write-Output "MSIX logo files created in $OutDir"
