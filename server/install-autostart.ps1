param(
  [string]$MongoUri = "mongodb://localhost:27017/media-flow",
  [int]$Port = 4789,
  [string]$TaskName = "MediaFlowHistoryServer"
)

$ErrorActionPreference = "Stop"
$serverDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$envFile = Join-Path $serverDir ".env"
$vbsPath = Join-Path $serverDir "start-hidden.vbs"
$nodeCmd = Get-Command node.exe -ErrorAction Stop
$nodePath = $nodeCmd.Source
$wscriptPath = Join-Path $env:WINDIR "System32\wscript.exe"

if (-not (Test-Path $envFile)) {
  @(
    "MONGODB_URI=$MongoUri"
    "PORT=$Port"
    "HOST=127.0.0.1"
  ) | Set-Content -Path $envFile -Encoding UTF8
  Write-Output "Created $envFile"
}

$vbsArgs = "//B //Nologo `"$vbsPath`" `"$nodePath`""
$registeredMode = ""

try {
  $action = New-ScheduledTaskAction -Execute $wscriptPath -Argument $vbsArgs -WorkingDirectory $serverDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  $registeredMode = "ScheduledTask ($TaskName)"
} catch {
  $startupDir = [Environment]::GetFolderPath("Startup")
  $shortcutPath = Join-Path $startupDir "$TaskName.lnk"
  $ws = New-Object -ComObject WScript.Shell
  $shortcut = $ws.CreateShortcut($shortcutPath)
  $shortcut.TargetPath = $wscriptPath
  $shortcut.Arguments = $vbsArgs
  $shortcut.WorkingDirectory = $serverDir
  $shortcut.WindowStyle = 7
  $shortcut.Save()
  $registeredMode = "StartupShortcut ($shortcutPath)"
}

# Stop any stale history-server.mjs process so the latest config loads cleanly
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like "*history-server.mjs*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Process -FilePath $wscriptPath -ArgumentList $vbsArgs -WorkingDirectory $serverDir -WindowStyle Hidden

$healthUrl = "http://127.0.0.1:$Port/health"
$health = $null
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 250
  try {
    $health = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2
    if ($health.ok) { break }
  } catch {}
}

if (-not $health -or -not $health.ok) {
  throw "MediaFlow history server did not respond on $healthUrl"
}

Write-Output "Installed auto-start via: $registeredMode"
Write-Output ("Health OK: " + ($health | ConvertTo-Json -Compress))
