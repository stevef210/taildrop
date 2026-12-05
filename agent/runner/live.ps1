<#
  Undertow live-runner watchdog: keep agent/runner/live.ts running until a fixed end time.

  It starts the live runner on the observer's store and waits for it. If the runner exits before the end time (crash,
  reboot of node), it waits a minute and starts it again; the runner itself skips slots the store already has and
  catches up the current slot only within its grace period. It stops for good at the end time or when agent\data\KILL
  exists (the runner and the observer stop on the same file).

  Paper only: the runner reads the store and simulates; it uses no RPC, holds no key and sends nothing.

    powershell -NoProfile -ExecutionPolicy Bypass -File agent\runner\live.ps1 -Store <file> -PoolsFile <file> -Until <iso>

  Logs: agent\data\runner\watchdog.log (one line per start and exit) and agent\data\runner\live-<stamp>.log/.err.
  It does not keep the machine awake: a sleeping PC ticks nothing (the slots are skipped, not decided late).
#>
param(
  [Parameter(Mandatory = $true)][string]$Store,
  [Parameter(Mandatory = $true)][string]$PoolsFile,
  [Parameter(Mandatory = $true)][string]$Until,
  # minutes past each half hour: 20 puts ticks at :20 and :50, five minutes after the observer's :15/:45 cycles
  [int]$OffsetMin = 20,
  [string]$Seed = "undertow-live-1",
  [string]$Node = ""
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$dir = Join-Path $repo "agent\data\runner"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$logFile = Join-Path $dir "watchdog.log"
$killFile = Join-Path $repo "agent\data\KILL"
function Write-WatchLog([string]$msg) {
  $line = "{0} {1}" -f (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ"), $msg
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}

$untilUtc = [DateTime]::Parse($Until, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)
if (-not $Node) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  $Node = if ($cmd) { $cmd.Source } else { Join-Path $env:USERPROFILE "tools\node\current\node.exe" }
}
$tsx = Join-Path $repo "node_modules\tsx\dist\cli.mjs"
if (-not (Test-Path -LiteralPath $Node)) { Write-WatchLog "cannot start: node not found at $Node"; exit 1 }
if (-not (Test-Path -LiteralPath $tsx)) { Write-WatchLog "cannot start: $tsx missing"; exit 1 }
# the commit the runner records in every row's provenance
$env:UNDERTOW_COMMIT = (& git -C $repo rev-parse --short HEAD 2>$null)
if (-not $env:UNDERTOW_COMMIT) { $env:UNDERTOW_COMMIT = "live" }

$argList = @(('"' + $tsx + '"'), "agent/runner/live.ts", "--store", ('"' + $Store + '"'), "--pools-file", ('"' + $PoolsFile + '"'),
  "--until", $untilUtc.ToString("yyyy-MM-ddTHH:mm:ssZ"), "--offset-min", "$OffsetMin", "--seed", $Seed)

Write-WatchLog ("watchdog pid $PID started: until " + $untilUtc.ToString("o") + ", store " + $Store)
while ($true) {
  if (Test-Path -LiteralPath $killFile) { Write-WatchLog "kill file present: stopping"; break }
  if ((Get-Date).ToUniversalTime() -ge $untilUtc) { Write-WatchLog "end time reached: stopping"; break }
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
  $out = Join-Path $dir "live-$stamp.log"
  $err = Join-Path $dir "live-$stamp.err"
  $p = Start-Process -PassThru -WindowStyle Hidden -WorkingDirectory $repo -FilePath $Node -ArgumentList $argList -RedirectStandardOutput $out -RedirectStandardError $err
  Set-Content -LiteralPath (Join-Path $dir "runner.pid") -Value $p.Id -Encoding ASCII
  Write-WatchLog ("runner pid " + $p.Id + " started; log " + $out)
  $p.WaitForExit()
  Write-WatchLog ("runner pid " + $p.Id + " exited with code " + $p.ExitCode)
  if ((Get-Date).ToUniversalTime() -ge $untilUtc -or (Test-Path -LiteralPath $killFile)) { continue }
  Start-Sleep -Seconds 60
}
