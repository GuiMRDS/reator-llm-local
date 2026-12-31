<#
  Clean-machine test of the packaged app (ADR-0007), meant for a fresh Windows runner.
  Never run it on a machine whose Reator data you care about: the last step deletes
  %LOCALAPPDATA%\reator-llm-local.

  Steps: fuse check, silent install, start (own Daemon + UI), optional Ollama round trip
  (start, pull, load, test, unload), quit (Runtime keeps running), start with Windows (the entry,
  the Task Manager's switch, no window at sign-in), uninstall keeping the data,
  reinstall, uninstall deleting the data, portable start. Writes a table to
  $env:GITHUB_STEP_SUMMARY (if set) and to installer-smoke.md, screenshots to -OutDir.
  Exits 1 when any step fails. ASCII only: Windows PowerShell 5.1 reads scripts as ANSI.
#>
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Portable,
  [string]$OutDir = "smoke-out",
  [switch]$WithOllama,
  [string]$Model = "qwen3:0.6b"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$Setup = (Resolve-Path $Setup).Path
$Portable = (Resolve-Path $Portable).Path

$AppName = "Reator LLM Local"
$InstallDir = Join-Path $env:LOCALAPPDATA "Programs\$AppName"
$Exe = Join-Path $InstallDir "$AppName.exe"
$DataDir = Join-Path $env:LOCALAPPDATA "reator-llm-local"
$LogDir = Join-Path $env:TEMP "reator-llm-local"
$ProfileDir = Join-Path $env:APPDATA $AppName
$Api = "http://127.0.0.1:4317"
$results = New-Object System.Collections.Generic.List[object]

function Add-Result([string]$step, [bool]$ok, [string]$detail) {
  $results.Add([pscustomobject]@{ Step = $step; Ok = $ok; Detail = $detail })
  $mark = if ($ok) { "PASS" } else { "FAIL" }
  Write-Host "[$mark] $step - $detail"
}

function Invoke-Step([string]$step, [scriptblock]$body) {
  try {
    $detail = & $body
    Add-Result $step $true ([string]$detail)
  } catch {
    # The Daemon says why in the answer's body; the exception only has the status code.
    $why = if ($_.ErrorDetails) { " $($_.ErrorDetails.Message)" } else { "" }
    Add-Result $step $false "$($_.Exception.Message)$why"
  }
}

function Get-Health {
  try { return Invoke-RestMethod "$Api/api/health" -TimeoutSec 2 } catch { return $null }
}

function Wait-Until([scriptblock]$cond, [int]$seconds, [string]$what) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    $v = & $cond
    if ($v) { return $v }
    Start-Sleep -Milliseconds 500
  }
  throw "timed out after $seconds s waiting for $what"
}

function Stop-App {
  Get-CimInstance Win32_Process -Filter "Name='$AppName.exe'" |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Save-Screen([string]$name) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bmp.Save((Join-Path $OutDir "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    return "$name.png"
  } catch {
    return "no screenshot ($($_.Exception.Message))"
  }
}

function Get-UninstallEntry {
  Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ItemProperty $_.PSPath } |
    Where-Object { $_.DisplayName -like "$AppName*" }
}

# Waits for that process only: Start-Process -Wait in PowerShell 7 also waits for every child,
# and an installer that opens its app at the end (Ollama's does) would never return.
function Invoke-Exe([string]$file, [string]$argLine, [int]$seconds) {
  $p = Start-Process -FilePath $file -ArgumentList $argLine -PassThru
  if (-not $p.WaitForExit($seconds * 1000)) { throw "$(Split-Path $file -Leaf) still running after $seconds s" }
  return $p.ExitCode
}

function Install-App {
  $code = Invoke-Exe $Setup "/S" 180
  if ($code -ne 0) { throw "installer exit code $code" }
  Wait-Until { Test-Path $Exe } 60 "the installed exe" | Out-Null
}

function Uninstall-App([string[]]$extra) {
  $entry = Get-UninstallEntry
  if (-not $entry) { throw "no Installed apps entry" }
  $uninstaller = ($entry.UninstallString -replace '"', '') -replace ' /currentuser', ''
  $argList = @("/S", "/currentuser") + $extra
  Start-Process -FilePath $uninstaller -ArgumentList $argList -Wait | Out-Null
  # The NSIS uninstaller copies itself to %TEMP% and returns at once: wait for its work.
  Wait-Until { -not (Test-Path $Exe) -and -not (Get-UninstallEntry) } 120 "the uninstall" | Out-Null
}

function Start-InstalledApp {
  Start-Process -FilePath $Exe | Out-Null
  Wait-Until { $h = Get-Health; if ($h -and $h.app -eq "reator-llm-local") { $h } } 90 "the Daemon"
}

# "Iniciar com o Windows" (ADR-0007): where Windows keeps the entry and the Task Manager's switch.
$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$ApprovedKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
$RunName = "local.reator-llm-local"

function Get-RunValue([string]$key) {
  $item = Get-ItemProperty $key -ErrorAction SilentlyContinue
  if ($item) { $item.$RunName }
}

function Set-TaskManagerOff {
  if (-not (Test-Path $ApprovedKey)) { New-Item $ApprovedKey -Force | Out-Null }
  $off = [byte[]](3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
  New-ItemProperty $ApprovedKey -Name $RunName -PropertyType Binary -Value $off -Force | Out-Null
}

# The app's own code in the npm Electron: the tray's menu can't be clicked on a runner.
function Invoke-StartupProbe([string]$what) {
  $answer = Join-Path $OutDir "startup.txt"
  Remove-Item $answer -ErrorAction SilentlyContinue
  $electron = Join-Path $PSScriptRoot "..\node_modules\electron\dist\electron.exe"
  $code = Invoke-Exe $electron "`"$OutDir\startup-probe.cjs`" `"$Exe`" $what `"$answer`"" 60
  if ($code -ne 0 -or -not (Test-Path $answer)) { throw "startup probe '$what' failed (exit $code)" }
  (Get-Content $answer -Raw).Trim()
}

function Get-AppWindow {
  Get-Process $AppName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
}

if (Get-Health) { throw "a Daemon already answers on ${Api}: this test needs a clean machine" }

# 1. RunAsNode fuse: the exe must not run as Node (ADR-0009).
Invoke-Step "Fuses (RunAsNode off)" {
  $probe = Join-Path $OutDir "ran-as-node.txt"
  Remove-Item $probe -ErrorAction SilentlyContinue
  $unpacked = Join-Path (Split-Path $Setup) "win-unpacked\$AppName.exe"
  $env:ELECTRON_RUN_AS_NODE = "1"
  try {
    $code = "require('fs').writeFileSync('$($probe -replace '\\', '/')', '1')"
    Start-Process -FilePath $unpacked -ArgumentList @("-e", "`"$code`"") | Out-Null
    Start-Sleep 8
  } finally {
    Remove-Item Env:ELECTRON_RUN_AS_NODE
    Stop-App
  }
  Start-Sleep 2
  if (Test-Path $probe) { throw "ELECTRON_RUN_AS_NODE=1 ran a script: the RunAsNode fuse is on" }
  "ELECTRON_RUN_AS_NODE=1 -e did not run the script"
}

# 2. Silent per-user install: exe, shortcuts and Installed apps entry, no admin.
Invoke-Step "Install (per user, silent)" {
  Install-App
  $desktop = Join-Path ([Environment]::GetFolderPath("Desktop")) "$AppName.lnk"
  $start = Join-Path ([Environment]::GetFolderPath("Programs")) "$AppName.lnk"
  if (-not (Test-Path $desktop)) { throw "no desktop shortcut" }
  if (-not (Test-Path $start)) { throw "no Start menu shortcut" }
  if (-not (Get-UninstallEntry)) { throw "no Installed apps entry" }
  if (-not (Test-Path (Join-Path $InstallDir "resources\daemon\dist\daemon.mjs"))) { throw "daemon.mjs missing" }
  $v = (Get-Item $Exe).VersionInfo
  "in $InstallDir; shortcuts and Installed apps entry present; $($v.ProductName) $($v.ProductVersion)"
}

# 3. Open: the app starts its own Daemon (utility process) and the UI it serves.
Invoke-Step "Open (Daemon + UI)" {
  $h = Start-InstalledApp
  $page = Invoke-WebRequest "$Api/" -UseBasicParsing -TimeoutSec 5
  if ($page.Content -notmatch "Reator LLM Local") { throw "UI not served" }
  $daemon = Get-CimInstance Win32_Process -Filter "Name='$AppName.exe'" |
    Where-Object { $_.CommandLine -match "--type=utility" }
  if (-not $daemon) { throw "no utility process (the Daemon runs in one, ADR-0009)" }
  $nodeDaemon = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "daemon.mjs" }
  if ($nodeDaemon) { throw "a node.exe runs daemon.mjs: the app should not need Node" }
  # Save a setting as the Agentes tab does (same value), so the app has written its data folder
  # even when no Runtime runs: the uninstall steps check that it is kept, then deleted.
  Invoke-RestMethod "$Api/api/settings" -Method Post -ContentType "application/json" -Body '{"gateway":{"allowLoad":false}}' -TimeoutSec 5 | Out-Null
  if (-not (Test-Path (Join-Path $DataDir "settings.json"))) { throw "saving a setting wrote no settings.json" }
  Start-Sleep 5
  $shot = Save-Screen "01-window"
  "Daemon $($h.version) in a utility process; UI served; settings saved; $shot"
}

# 4. Optional: Ollama round trip through the Daemon.
$ollamaRunning = $false
$ollamaBy = ""
if ($WithOllama) {
  Invoke-Step "Ollama: install and start" {
    $setupOllama = Join-Path $env:TEMP "OllamaSetup.exe"
    & curl.exe -fsSL --max-time 600 -o $setupOllama "https://ollama.com/download/OllamaSetup.exe"
    if ($LASTEXITCODE -ne 0) { throw "Ollama download failed (curl exit $LASTEXITCODE)" }
    $code = Invoke-Exe $setupOllama "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART" 600
    if ($code -ne 0) { throw "Ollama installer exit code $code" }
    $snap = Wait-Until {
      $s = Invoke-RestMethod "$Api/api/snapshot" -TimeoutSec 5
      $o = $s.runtimes | Where-Object id -eq "ollama"
      if ($o.state -in @("stopped", "running")) { $o }
    } 120 "the Daemon to detect Ollama"
    $script:ollamaBy = if ($snap.state -eq "running") { "already running (started by Ollama's own app)" } else { "started by the Daemon" }
    if ($snap.state -ne "running") {
      Invoke-RestMethod "$Api/api/actions" -Method Post -ContentType "application/json" `
        -Body '{"kind":"start","runtimeId":"ollama"}' -TimeoutSec 180 | Out-Null
    }
    Wait-Until {
      $o = (Invoke-RestMethod "$Api/api/snapshot" -TimeoutSec 5).runtimes | Where-Object id -eq "ollama"
      $o.state -eq "running"
    } 180 "Ollama running" | Out-Null
    $script:ollamaRunning = $true
    "Ollama installed; $ollamaBy"
  }
  Invoke-Step "Ollama: load and test $Model" {
    $ollama = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
    $code = Invoke-Exe $ollama "pull $Model" 900
    if ($code -ne 0) { throw "ollama pull exit code $code" }
    Wait-Until {
      $o = (Invoke-RestMethod "$Api/api/snapshot" -TimeoutSec 5).runtimes | Where-Object id -eq "ollama"
      $o.models | Where-Object id -eq $Model
    } 120 "the model in the Daemon's list" | Out-Null
    $body = @{ kind = "load"; runtimeId = "ollama"; modelId = $Model } | ConvertTo-Json -Compress
    Invoke-RestMethod "$Api/api/actions" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 300 | Out-Null
    $url = "$Api/api/models/ollama/$([uri]::EscapeDataString($Model))/test"
    $test = Invoke-WebRequest $url -Method Post -ContentType "application/json" `
      -Body '{"prompt":"Responda apenas: OK"}' -UseBasicParsing -TimeoutSec 120
    # A streamed answer (NDJSON) comes back as bytes, not text.
    $text = if ($test.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($test.Content) } else { [string]$test.Content }
    $text | Out-File -Encoding utf8 (Join-Path $OutDir "model-test.ndjson")
    if ($text -notmatch '"outcome":"ok"') { throw "test did not end ok: $($text.Substring(0, [Math]::Min(300, $text.Length)))" }
    $tps = if ($text -match '"tokensPerSecond":([0-9.]+)') { $Matches[1] } else { "?" }
    $shot = Save-Screen "02-loaded"
    "loaded and tested: $tps tokens/s; $shot"
  }
}

# 5. Quit: the app and its Daemon end; a Runtime it started keeps running (ADR-0006).
Invoke-Step "Quit (Runtimes stay on)" {
  # The tray's Sair can't be clicked on a runner: end the app's processes instead.
  Stop-App
  Wait-Until { -not (Get-Health) } 20 "the Daemon to stop" | Out-Null
  if ($ollamaRunning) {
    Start-Sleep 3
    $ok = try { Invoke-RestMethod "http://127.0.0.1:11434/api/version" -TimeoutSec 3 } catch { $null }
    if (-not $ok) { throw "Ollama stopped together with the app" }
    "Daemon stopped with the app; Ollama still answers"
  } else {
    "Daemon stopped with the app"
  }
}

# 6. Start with Windows: off until asked, obeys the Task Manager, opens in the tray only. Left on
#    and switched off by the Task Manager, so the uninstall has both values to remove.
Invoke-Step "Start with Windows" {
  Push-Location (Join-Path $PSScriptRoot "..")
  try {
    & node node_modules/electron/install.js
    if ($LASTEXITCODE -ne 0) { throw "couldn't get the npm Electron" }
    & npx esbuild scripts/startup-probe.mjs --bundle --platform=node --format=cjs --external:electron "--outfile=$OutDir/startup-probe.cjs" --log-level=warning
    if ($LASTEXITCODE -ne 0) { throw "couldn't bundle the probe" }
  } finally { Pop-Location }
  if ((Invoke-StartupProbe "state") -ne "false" -or (Get-RunValue $RunKey)) { throw "on without being asked" }
  if ((Invoke-StartupProbe "on") -ne "true") { throw "still off after switching on" }
  $command = Get-RunValue $RunKey
  if ($command -ne "`"$Exe`" --hidden") { throw "unexpected entry: $command" }
  Set-TaskManagerOff
  if ((Invoke-StartupProbe "state") -ne "false") { throw "the Task Manager's switch is ignored" }
  if ((Invoke-StartupProbe "on") -ne "true") { throw "can't be switched on again" }
  if ((Invoke-StartupProbe "off") -ne "false" -or (Get-RunValue $RunKey)) { throw "entry left after switching off" }
  if ((Invoke-StartupProbe "on") -ne "true") { throw "still off after switching on" }

  Start-Process -FilePath $Exe -ArgumentList "--hidden" | Out-Null
  Wait-Until { Get-Health } 90 "the Daemon" | Out-Null
  Start-Sleep 8
  if (Get-AppWindow) { throw "a window opened at sign-in" }
  $shot = Save-Screen "03-tray-only"
  Start-Process -FilePath $Exe | Out-Null
  Wait-Until { Get-AppWindow } 30 "the window, asked for by opening the app again" | Out-Null
  Stop-App
  Wait-Until { -not (Get-Health) } 20 "the Daemon to stop" | Out-Null
  Set-TaskManagerOff
  "$command; Task Manager obeyed; no window until the app is opened; $shot"
}

# 7. Uninstall keeping the history (default).
Invoke-Step "Uninstall keeping the history" {
  if (-not (Test-Path $DataDir)) { throw "no data folder to keep (the app never wrote it)" }
  $before = (Get-ChildItem $DataDir | Measure-Object).Count
  Uninstall-App @()
  if (-not (Test-Path $DataDir)) { throw "the data folder was deleted" }
  if (Test-Path $ProfileDir) { throw "Electron profile left in $ProfileDir" }
  if (Test-Path (Join-Path ([Environment]::GetFolderPath("Desktop")) "$AppName.lnk")) { throw "desktop shortcut left" }
  if ((Get-RunValue $RunKey) -or (Get-RunValue $ApprovedKey)) { throw "start with Windows left behind" }
  "program, shortcuts, start with Windows and Electron profile removed; data kept ($before files)"
}

# 8. Reinstall, open once, uninstall deleting the history. A Runtime that is still running keeps
#    its log in %TEMP%\reator-llm-local open, and Windows can't delete an open file: switch Ollama
#    off first, as a user would (uninstalling never switches a Runtime off).
if ($ollamaRunning) {
  Get-Process "ollama app", ollama -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $ollamaRunning = $false
  Start-Sleep 2
}
Invoke-Step "Uninstall deleting the history" {
  Install-App
  Start-InstalledApp | Out-Null
  Start-Sleep 3
  Stop-App
  Wait-Until { -not (Get-Health) } 20 "the Daemon to stop" | Out-Null
  New-Item -ItemType Directory -Force $LogDir | Out-Null
  Uninstall-App @("/DELETEDATA=1")
  if (Test-Path $DataDir) { throw "data folder still there" }
  if (Test-Path $LogDir) { throw "log folder still there" }
  "data folder and logs removed"
}

# 9. Portable: starts without installing and serves the UI.
Invoke-Step "Portable" {
  Start-Process -FilePath $Portable | Out-Null
  $h = Wait-Until { $x = Get-Health; if ($x -and $x.app -eq "reator-llm-local") { $x } } 120 "the portable Daemon"
  Start-Sleep 5
  $shot = Save-Screen "04-portable"
  Stop-App
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $Portable } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  "Daemon $($h.version) answered; $shot"
}

$table = "| Step | Result | Detail |`n| --- | --- | --- |`n"
foreach ($r in $results) {
  $mark = if ($r.Ok) { "PASS" } else { "FAIL" }
  $table += "| $($r.Step) | $mark | $($r.Detail -replace '\|', '/') |`n"
}
$table | Out-File -Encoding utf8 (Join-Path $OutDir "installer-smoke.md")
if ($env:GITHUB_STEP_SUMMARY) { $table | Out-File -Encoding utf8 -Append $env:GITHUB_STEP_SUMMARY }
Write-Host $table
if ($results | Where-Object { -not $_.Ok }) { exit 1 }
