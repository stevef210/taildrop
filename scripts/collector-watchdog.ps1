<#
  Collector watchdog: start scripts/collector.ts if no collector process is running.

  Meant for a Windows scheduled task that runs it at logon and every 15 minutes, so the panel
  collector comes back by itself after a reboot, a crash or a killed process (Dec 3 and Dec 4 lost
  9.5 h and 14 h of cycles that way). It never starts a second collector: any node process whose
  command line runs scripts/collector.ts counts as running. A restart inside a half-hour window
  re-collects that window's cycle id; the collector dataset loader keeps one row per pool and cycle.

  It does not keep the machine awake: a sleeping PC collects nothing (set Windows to not sleep).

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\collector-watchdog.ps1 [-DryRun] [-Node <node.exe>]

  Each start is logged to data\collector\watchdog.log (gitignored with the rest of data/).
#>
param(
  [switch]$DryRun,
  [string]$Node = ""
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$logFile = Join-Path $repo "data\collector\watchdog.log"
function Write-WatchLog([string]$msg) {
  $line = "{0} {1}" -f (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ"), $msg
  if (-not $DryRun) { Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 }
  Write-Output $line
}

$running = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*scripts/collector.ts*" -or $_.CommandLine -like "*scripts\collector.ts*" })
if ($running.Count -gt 0) {
  if ($DryRun) { Write-WatchLog ("running: pid " + (($running | ForEach-Object { $_.ProcessId }) -join ", ") + "; nothing to do") }
  exit 0
}

if (-not $Node) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  $Node = if ($cmd) { $cmd.Source } else { Join-Path $env:USERPROFILE "tools\node\current\node.exe" }
}
if (-not (Test-Path -LiteralPath $Node)) { Write-WatchLog "cannot start: node not found at $Node"; exit 1 }
$tsx = Join-Path $repo "node_modules\tsx\dist\cli.mjs"
if (-not (Test-Path -LiteralPath $tsx)) { Write-WatchLog "cannot start: $tsx missing (run npm install)"; exit 1 }

if ($DryRun) { Write-WatchLog "no collector running; would start it with $Node"; exit 0 }
$p = Start-Process -PassThru -WindowStyle Hidden -WorkingDirectory $repo -FilePath $Node -ArgumentList ('"' + $tsx + '"'), "scripts/collector.ts", "--panel", "200", "--cadence", "30"
Write-WatchLog ("no collector was running; started pid " + $p.Id)
