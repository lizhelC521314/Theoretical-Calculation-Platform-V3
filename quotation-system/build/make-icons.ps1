$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$srcPath = Join-Path $root 'public\logo.png'
$src = [System.Drawing.Image]::FromFile($srcPath)

# 侧栏 / 文档页眉用：等比缩放到 800 宽，减小内嵌体积
$logoW = 800
$logoH = [int][Math]::Round($src.Height * $logoW / $src.Width)
$logoBmp = New-Object System.Drawing.Bitmap($logoW, $logoH)
$lg = [System.Drawing.Graphics]::FromImage($logoBmp)
$lg.Clear([System.Drawing.Color]::White)
$lg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$lg.DrawImage($src, 0, 0, $logoW, $logoH)
$lg.Dispose()
$logoTmp = Join-Path $root 'public\logo-web.png'
$logoBmp.Save($logoTmp, [System.Drawing.Imaging.ImageFormat]::Png)
$logoBmp.Dispose()
$src.Dispose()
Move-Item $logoTmp $srcPath -Force

$src = [System.Drawing.Image]::FromFile($srcPath)

# 应用图标：裁取左侧钻石徽标（含 BESTE 字样），白底方形居中
$markX = 45
$markY = 60
$markW = 250
$markH = 155
$srcRect = New-Object System.Drawing.Rectangle($markX, $markY, $markW, $markH)

foreach ($size in @(512, 256)) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $targetW = [int]($size * 0.82)
  $targetH = [int][Math]::Round($markH * $targetW / $markW)
  $targetRect = New-Object System.Drawing.Rectangle([int](($size - $targetW) / 2), [int](($size - $targetH) / 2), $targetW, $targetH)
  $g.DrawImage($src, $targetRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  if ($size -eq 512) {
    $bmp.Save((Join-Path $PSScriptRoot 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  }
  $bmp.Save((Join-Path $PSScriptRoot "icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

# 将 256 PNG 封装为单尺寸 ICO（PNG 压缩格式，Windows 支持）
& node (Join-Path $PSScriptRoot 'make-ico.cjs')
Remove-Item (Join-Path $PSScriptRoot 'icon-256.png') -ErrorAction SilentlyContinue
Remove-Item (Join-Path $PSScriptRoot 'icon-512.png') -ErrorAction SilentlyContinue

$src.Dispose()
Write-Output 'icons generated'
