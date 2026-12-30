# What the installed desktop app costs this Windows machine: CPU by process, memory, disk, and
# (with -Startup) how long the window takes to show up. Run it by hand before and after a change,
# on the same machine and the same tab: CI machines vary too much to compare.
#
#   powershell -ExecutionPolicy Bypass -File scripts/measure-weight.ps1 [-Seconds 20] [-Exe <path>]
#   powershell -ExecutionPolicy Bypass -File scripts/measure-weight.ps1 -Startup   (app closed)
param(
  [int]$Seconds = 20,
  [string]$Exe = "$env:LOCALAPPDATA\Programs\Reator LLM Local\Reator LLM Local.exe",
  [switch]$Startup
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Exe)) { throw "Not found: $Exe" }
$Exe = (Resolve-Path -LiteralPath $Exe).Path
function Get-App { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $Exe }) }

if ($Startup) {
  if ((Get-App).Count) { throw 'The app is open: quit it (tray icon > Sair) and run this again.' }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $Exe -PassThru
  do {
    Start-Sleep -Milliseconds 20
    $p.Refresh()
    if ($p.HasExited) { throw 'The app closed before showing a window.' }
    if ($clock.Elapsed.TotalSeconds -gt 40) { throw 'No window after 40 s.' }
  } while ($p.MainWindowHandle -eq 0)
  'Window on screen after {0:n0} ms' -f $clock.Elapsed.TotalMilliseconds
  return
}

$procs = Get-App
if (-not $procs.Count) { throw 'The app is closed: open it and run this again.' }
$ids = $procs.ProcessId
# The metrics loop (ADR-0005) is a child of the Daemon.
$procs += @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $ids -contains $_.ParentProcessId })

$before = @{}
foreach ($p in $procs) { $before[$p.ProcessId] = (Get-Process -Id $p.ProcessId).TotalProcessorTime }
$clock = [Diagnostics.Stopwatch]::StartNew()
Start-Sleep -Seconds $Seconds
$elapsed = $clock.Elapsed.TotalMilliseconds
$rows = foreach ($p in $procs) {
  $now = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if (-not $now) { continue }
  $role = 'main'
  if ($p.Name -eq 'powershell.exe') { $role = 'metrics loop' }
  elseif ($p.CommandLine -match '--utility-sub-type=(\S+)') { $role = $matches[1] }
  elseif ($p.CommandLine -match '--type=(\S+)') { $role = $matches[1] }
  [pscustomobject]@{
    Process      = $role
    'CPU % of one core' = [math]::Round(100 * ($now.TotalProcessorTime - $before[$p.ProcessId]).TotalMilliseconds / $elapsed, 1)
    'Memory MB'  = [math]::Round($now.WorkingSet64 / 1MB)
  }
}
$rows | Format-Table -AutoSize
'CPU total: {0:n1}% of one core' -f ($rows | Measure-Object 'CPU % of one core' -Sum).Sum
'Memory total: {0:n0} MB' -f ($rows | Measure-Object 'Memory MB' -Sum).Sum
'On disk: {0:n0} MB' -f ((Get-ChildItem -LiteralPath (Split-Path $Exe) -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
