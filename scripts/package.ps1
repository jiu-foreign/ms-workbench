# Package the plugin into a portable zip (no local config, no test artifacts).
#
# Usage (PowerShell):
#   powershell -ExecutionPolicy Bypass -File scripts/package.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/package.ps1 -Version 2.0.1
#
param(
  [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Version) {
  $Version = (Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
}
$name = "ms-workbench-$Version"
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist $name

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null

$excludeDirs = @('.git', 'node_modules', 'dist', 'test\.tmp', 'test\.tmp2', '__pycache__')
$excludeFiles = @('config.local.json', '*.log', '.DS_Store', 'Thumbs.db')

Get-ChildItem $root -Force | Where-Object {
  $_.Name -notin @('.git', 'node_modules', 'dist')
} | ForEach-Object {
  $target = Join-Path $stage $_.Name
  if ($_.PSIsContainer) {
    Copy-Item $_.FullName $target -Recurse -Force
  } else {
    Copy-Item $_.FullName $target -Force
  }
}

# Remove files/dirs that must not ship.
foreach ($rel in $excludeDirs) {
  $p = Join-Path $stage $rel
  if (Test-Path $p) { Remove-Item $p -Recurse -Force }
}
foreach ($pattern in $excludeFiles) {
  Get-ChildItem $stage -Recurse -File -Filter $pattern -ErrorAction SilentlyContinue |
    Remove-Item -Force
}

$zip = Join-Path $dist "$name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $stage -DestinationPath $zip -CompressionLevel Optimal

Write-Host ""
Write-Host "packaged: $zip"
Write-Host "contents:"
Get-ChildItem $stage | Select-Object Name | Format-Table -AutoSize | Out-String | Write-Host
