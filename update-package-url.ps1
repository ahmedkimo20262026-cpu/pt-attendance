# Updates the public URL inside the reception package and rezips it.
# Usage: .\update-package-url.ps1 https://xxxx.trycloudflare.com
param([Parameter(Mandatory = $true)][string]$NewUrl)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pkg = Join-Path $root "reception-package"
$zip = Join-Path (Split-Path $root -Parent) "تثبيت-جهاز-الريسيبشن.zip"

if ($NewUrl -notmatch "^https?://") { Write-Host "ERROR: URL must start with http:// or https://"; exit 1 }

$utf8 = New-Object System.Text.UTF8Encoding($false)

# 1) app-url.txt (no BOM - the .bat reads it with cmd)
[System.IO.File]::WriteAllText((Join-Path $pkg "app-url.txt"), $NewUrl, $utf8)

# 2) install.ps1 fallback default
$ps1Path = Join-Path $pkg "install.ps1"
$ps1 = [System.IO.File]::ReadAllText($ps1Path, [System.Text.Encoding]::UTF8)
$ps1 = [regex]::Replace($ps1, '(?m)^\$url = "https?://[^"]*"', '$url = "' + $NewUrl + '"')
$bytes = [System.IO.File]::ReadAllBytes($ps1Path)
$bom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
[System.IO.File]::WriteAllText($ps1Path, $ps1, (New-Object System.Text.UTF8Encoding($bom)))

# 3) HTML page (link text + APP_URL var)
$htmlPath = Join-Path $pkg "افتح-التطبيق.html"
$html = [System.IO.File]::ReadAllText($htmlPath, [System.Text.Encoding]::UTF8)
$html = [regex]::Replace($html, '(?s)id="appLink" href="[^"]*">[^<]*<', 'id="appLink" href="' + $NewUrl + '">' + $NewUrl + '<')
$html = [regex]::Replace($html, 'var APP_URL = "[^"]*";', 'var APP_URL = "' + $NewUrl + '";')
[System.IO.File]::WriteAllText($htmlPath, $html, $utf8)

# 4) instructions txt
$txtPath = Join-Path $pkg "اقرأ-تعليمات-التثبيت.txt"
$txt = [System.IO.File]::ReadAllText($txtPath, [System.Text.Encoding]::UTF8)
$txt = [regex]::Replace($txt, 'https?://[^\s]+', $NewUrl, 1)
[System.IO.File]::WriteAllText($txtPath, $txt, $utf8)

# 5) rebuild the zip
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $pkg "*") -DestinationPath $zip -CompressionLevel Optimal

Write-Host "OK - URL updated to: $NewUrl"
Write-Host "Package rebuilt: $zip ($((Get-Item $zip).Length) bytes)"
