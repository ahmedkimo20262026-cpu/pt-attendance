# Creates a desktop shortcut for the PT Attendance app (reception device).
# URL comes from app-url.txt next to this script.
# Tries: Arabic name -> English name -> simple .url file, and writes install-log.txt
$ErrorActionPreference = "Continue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$logPath = Join-Path $here "install-log.txt"
$log = @()
function Log($m) { $script:log += ("[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $m) }

# --- read the URL ---
$url = "https://pt-attendance-production-f1333c49.up.railway.app"
$urlFile = Join-Path $here "app-url.txt"
if (Test-Path $urlFile) {
  $line = Get-Content $urlFile -Encoding UTF8 | Where-Object { $_.Trim() -ne "" } | Select-Object -First 1
  if ($line) { $url = $line.Trim() }
}
Log "URL: $url"

# --- resolve a usable Desktop folder (handle missing / redirected folders) ---
$desktop = [Environment]::GetFolderPath("Desktop")
Log "Known Desktop folder: '$desktop'"
if ([string]::IsNullOrWhiteSpace($desktop) -or -not (Test-Path $desktop)) {
  $fallback = Join-Path $env:USERPROFILE "Desktop"
  Log "Trying fallback: '$fallback'"
  if (-not (Test-Path $fallback)) {
    try { New-Item -ItemType Directory -Path $fallback -Force | Out-Null; Log "Created: $fallback" }
    catch { Log "Could not create folder: $($_.Exception.Message)" }
  }
  if (Test-Path $fallback) { $desktop = $fallback }
}
if ([string]::IsNullOrWhiteSpace($desktop) -or -not (Test-Path $desktop)) {
  Log "ERROR: no usable Desktop folder found"
  $desktop = $null
} else {
  Log "Using Desktop: '$desktop'"
}

$madeName = ""
$ok = $false

if ($desktop) {
  $shell = New-Object -ComObject WScript.Shell

  # 1) try Arabic name, then English name
  foreach ($name in @("نظام متابعة الحضور.lnk", "PT Attendance.lnk")) {
    try {
      $lnkPath = Join-Path $desktop $name
      $sc = $shell.CreateShortcut($lnkPath)
      $sc.TargetPath = $url
      $sc.Description = "PT Attendance - Reception"
      $sc.Save()
      if (Test-Path $lnkPath) {
        Log "OK shortcut: $lnkPath"
        $madeName = $name
        $ok = $true
        break
      }
      Log "Save reported success but file missing: $lnkPath"
    } catch {
      Log "Failed ($name): $($_.Exception.Message)"
    }
  }

  # 2) last resort: plain .url file (ASCII name, always works)
  if (-not $ok) {
    try {
      $urlPath = Join-Path $desktop "PT Attendance.url"
      [System.IO.File]::WriteAllText($urlPath, "[InternetShortcut]`r`nURL=$url`r`n", (New-Object System.Text.ASCIIEncoding))
      if (Test-Path $urlPath) {
        Log "OK url file: $urlPath"
        $madeName = "PT Attendance.url"
        $ok = $true
      }
    } catch {
      Log "url file failed: $($_.Exception.Message)"
    }
  }
}

Log ($(if ($ok) { "RESULT: SUCCESS -> $madeName" } else { "RESULT: FAILED" }))
try {
  [System.IO.File]::WriteAllText($logPath, (($log -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
} catch { }

if ($ok) {
  Write-Host "SUCCESS: shortcut created on Desktop -> $madeName"
  Write-Host "URL: $url"
  exit 0
} else {
  Write-Host "FAILED - open install-log.txt for details"
  exit 1
}
