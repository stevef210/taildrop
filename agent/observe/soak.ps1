<#
  Undertow soak watchdog: keep one observer run going until a fixed end time.

  It starts agent/observe/cli.ts with the soak settings and waits for it. If the observer exits before the end time
  (crash, heap cap, reboot of node), it waits a minute and starts it again with the same pool file and end time; the
  observer's --align resumes the schedule and records missed slots as schedule-gap observations. It stops for good
  at the end time or when agent/data/KILL exists (the observer stops on the same file).

  Read-only and paper research only: the observer's RPC guard allows only read methods.

    powershell -NoProfile -ExecutionPolicy Bypass -File agent\observe\soak.ps1 -PoolsFile <file> -Until <iso> [-Store <file>]

  Logs: agent\data\soak\watchdog.log (one line per start and exit) and agent\data\soak\observe-<stamp>.log/.err
  (each observer process). agent\data\soak\observer.pid holds the current observer's PID.
  It does not keep the machine awake: a sleeping PC observes nothing.

  One observer at a time: a second watchdog for the same store exits at once (a named mutex, released by Windows when
  the holder dies), and a watchdog that finds the observer of an earlier watchdog still running (observer.pid names a
  live agent/observe/cli.ts process, e.g. after the task's PowerShell was ended but its child was not) waits for that
  one instead of starting another. Two observers on one store would read every slot twice and double the RPC load.
#>
param(
  [Parameter(Mandatory = $true)][string]$PoolsFile,
  [Parameter(Mandatory = $true)][string]$Until,
  [string]$Store = "",
  [int]$Cadence = 1800,
  # seconds after each multiple of the cadence: 900 puts slots at :15 and :45, clear of the TailDrop collector's :00/:30
  [int]$Offset = 0,
  [int]$DayGpa = 10000,
  [string]$Node = "",
  [string]$EnvFile = ""
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$dir = Join-Path $repo "agent\data\soak"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$logFile = Join-Path $dir "watchdog.log"
$killFile = Join-Path $repo "agent\data\KILL"
function Write-WatchLog([string]$msg) {
  $line = "{0} {1}" -f (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ"), $msg
  # a log file held open by a reader must not end the watchdog (its observer would be orphaned)
  try { Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 } catch { }
}
$pidFile = Join-Path $dir "observer.pid"
# the observer an earlier watchdog started, if it is still running (the PID must still be an observer, not a reused id)
function Get-LiveObserver {
  try {
    if (-not (Test-Path -LiteralPath $pidFile)) { return $null }
    $id = 0
    if (-not [int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$id)) { return $null }
    $w = Get-CimInstance Win32_Process -Filter "ProcessId = $id"
    if ($w -and $w.CommandLine -match 'observe[\\/]cli\.ts') { return Get-Process -Id $id }
  } catch { }
  return $null
}

$untilUtc = [DateTime]::Parse($Until, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)
if (-not $Node) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  $Node = if ($cmd) { $cmd.Source } else { Join-Path $env:USERPROFILE "tools\node\current\node.exe" }
}
$tsx = Join-Path $repo "node_modules\tsx\dist\cli.mjs"
if (-not (Test-Path -LiteralPath $Node)) { Write-WatchLog "cannot start: node not found at $Node"; exit 1 }
if (-not (Test-Path -LiteralPath $tsx)) { Write-WatchLog "cannot start: $tsx missing"; exit 1 }

# public endpoint, whatever .env says; the CoinGecko key comes from the env file (never printed)
$env:RPC_URL = "https://api.mainnet-beta.solana.com"
if ($EnvFile) {
  # only the CoinGecko key is taken from it; nothing is logged
  foreach ($l in Get-Content -LiteralPath $EnvFile) {
    if ($l -match '^\s*COINGECKO_API_KEY\s*=\s*"?([^"#\s]+)"?') { $env:COINGECKO_API_KEY = $Matches[1] }
  }
}
$runMinutes = [int][Math]::Ceiling(($untilUtc - (Get-Date).ToUniversalTime()).TotalMinutes) + 60
$argList = @(('"' + $tsx + '"'), "agent/observe/cli.ts", "--pools-file", ('"' + $PoolsFile + '"'), "--align", "--cadence", "$Cadence", "--offset", "$Offset",
  "--until", $untilUtc.ToString("yyyy-MM-ddTHH:mm:ssZ"), "--on-day-cap", "skip", "--cycles", "500", "--max-pools", "25",
  "--max-minutes", "$runMinutes", "--max-rpc", "300000", "--max-cg", "3000", "--day-gpa", "$DayGpa")
if ($Store) { $argList += @("--db", ('"' + $Store + '"')) }

# one watchdog per store (or per checkout without -Store): a second one, e.g. a manual start next to the task, exits
$storeKey = if ($Store) { [IO.Path]::GetFullPath($Store).ToLowerInvariant() } else { $repo.ToLowerInvariant() }
$keyHash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($storeKey))).Replace("-", "").Substring(0, 16)
$mutex = New-Object System.Threading.Mutex($false, "Global\UndertowSoakWatchdog-$keyHash")
$owned = $false
try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { Write-WatchLog "watchdog pid $PID not started: another watchdog for this store is running"; exit 0 }

Write-WatchLog ("watchdog pid $PID started: until " + $untilUtc.ToString("o") + ", pools " + $PoolsFile)
while ($true) {
  if (Test-Path -LiteralPath $killFile) { Write-WatchLog "kill file present: stopping"; break }
  if ((Get-Date).ToUniversalTime() -ge $untilUtc) { Write-WatchLog "end time reached: stopping"; break }
  $p = Get-LiveObserver
  if ($p) {
    Write-WatchLog ("observer pid " + $p.Id + " from an earlier watchdog is still running: waiting for it, not starting another")
  } else {
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
    $out = Join-Path $dir "observe-$stamp.log"
    $err = Join-Path $dir "observe-$stamp.err"
    $p = Start-Process -PassThru -WindowStyle Hidden -WorkingDirectory $repo -FilePath $Node -ArgumentList $argList -RedirectStandardOutput $out -RedirectStandardError $err
    # keep a handle open, or ExitCode reads empty after the process exits
    $null = $p.Handle
    Set-Content -LiteralPath $pidFile -Value $p.Id -Encoding ASCII
    Write-WatchLog ("observer pid " + $p.Id + " started; log " + $out)
  }
  $p.WaitForExit()
  Write-WatchLog ("observer pid " + $p.Id + " exited with code " + $p.ExitCode)
  if ((Get-Date).ToUniversalTime() -ge $untilUtc -or (Test-Path -LiteralPath $killFile)) { continue }
  Start-Sleep -Seconds 60
}
