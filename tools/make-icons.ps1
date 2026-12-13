# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (c) 2026 Oliver Gardiner
#
# Makes the app's install icons (icons/icon-192.png, icons/icon-512.png and
# icons/icon-maskable-512.png) from Perspective Amplification's app icon,
# app-icon-1024.png in the website repository's assets/logo/, as the web app
# style standard directs. The maskable icon fills the square with ink and
# keeps the icon inside the middle 80 %, so Android's adaptive icons can crop
# it. Run from the repository root, giving the path to app-icon-1024.png:
#   powershell -File tools/make-icons.ps1 <path to app-icon-1024.png>

param([Parameter(Mandatory = $true)][string]$Source)

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
$src = [System.Drawing.Image]::FromFile((Resolve-Path $Source))
$ink = [System.Drawing.ColorTranslator]::FromHtml('#17141F')

function Save-Icon([int]$size, [double]$scale, [bool]$fill, [string]$out) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  if ($fill) { $g.Clear($ink) } else { $g.Clear([System.Drawing.Color]::Transparent) }
  $inner = [int][math]::Round($size * $scale)
  $off = [int][math]::Floor(($size - $inner) / 2)
  $g.DrawImage($src, $off, $off, $inner, $inner)
  $g.Dispose()
  $bmp.Save((Join-Path (Get-Location) $out), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Save-Icon 192 1.0 $false 'icons/icon-192.png'
Save-Icon 512 1.0 $false 'icons/icon-512.png'
Save-Icon 512 0.8 $true 'icons/icon-maskable-512.png'
$src.Dispose()
